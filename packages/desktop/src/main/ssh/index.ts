import { randomUUID } from 'node:crypto'
import path from 'node:path'
import { app, BrowserWindow, dialog, ipcMain, type IpcMainInvokeEvent } from 'electron'
import log from 'electron-log'
import { hasSupportedDocumentExtension } from 'common/filesystem/paths'
import type {
  SshConfigHost,
  SshConfigImportResult,
  SshBookmarkInput,
  SshConfigSnapshot,
  SshConnectResult,
  SshConnectionStatus,
  SshRemoteEntry,
  SshResult,
  SshServerConfig,
  SshServerInput
} from '@shared/types/ssh'
import { onInternalChannel } from '../utils/internalIpc'
import type EditorWindow from '../windows/editor'
import {
  importConfigHost,
  listConfigHosts,
  nodeConfigFileSystem,
  nodeReaderEnvironment,
  readSshConfig
} from './configImport'
import { SshConfigStore, keytarVault } from './configStore'
import { chooseUnsyncedAction, confirmOverwrite, hostKeyPrompter, windowById } from './dialogs'
import { errorMessage, tr } from './messages'
import { MirrorSync, type DownloadResult } from './mirrorSync'
import { listRemoteDirectory, statRemoteIfExists } from './remoteFs'
import { SshSessionManager } from './sessionManager'
import {
  fail,
  isValidId,
  normalizeRemotePath,
  ok,
  resolveJumpChain,
  resolveRemotePath,
  sanitizeOneTimeSecrets
} from './validation'

export interface SshFeatureOptions {
  userDataPath: string
  getEditorForWebContents(sender: Electron.WebContents): EditorWindow | undefined
}

// Bounds how long quitting waits for uploads; the remote file is never left truncated.
const QUIT_UPLOAD_TIMEOUT_MS = 30_000
const CONNECTION_FIELDS: ReadonlyArray<keyof SshServerConfig> = [
  'host',
  'port',
  'username',
  'authMethod',
  'privateKeyPath',
  'jumpServerId'
]

const changesConnection = (before: SshServerConfig | undefined, after: SshServerConfig): boolean =>
  !before || CONNECTION_FIELDS.some((field) => before[field] !== after[field])

const broadcast = (send: (window: BrowserWindow) => void): void => {
  for (const window of BrowserWindow.getAllWindows()) {
    if (!window.isDestroyed()) send(window)
  }
}

type NoticeType = 'error' | 'warning' | 'info'

const notify = (window: BrowserWindow | null, type: NoticeType, message: string): void => {
  if (!window || window.isDestroyed()) return
  window.webContents.send('mt::show-notification', { title: tr('sideBar.remote.title'), type, message })
}

const notifyAll = (type: NoticeType, message: string): void => {
  broadcast((window) => notify(window, type, message))
}

const invalidInput = (): SshResult<never> => fail('invalid-input', tr('sideBar.remote.errors.invalidPath'))

const delay = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms))

/** Wires SSH server settings, remote browsing and remote file editing into the main process. */
export const registerSshFeature = ({ userDataPath, getEditorForWebContents }: SshFeatureOptions): void => {
  const store = new SshConfigStore(path.join(userDataPath, 'ssh-remotes.json'), keytarVault, randomUUID)

  const handleStatus = (serverId: string, status: SshConnectionStatus): void => {
    broadcast((window) => window.webContents.send('mt::ssh::status-changed', serverId, status))
    if (status === 'connected') void retryPendingUploads(serverId)
  }
  const sessions = new SshSessionManager(store, hostKeyPrompter, handleStatus)
  const mirror = new MirrorSync(path.join(userDataPath, 'ssh-mirror'), {
    async getSession(serverId) {
      const result = await sessions.connect(serverId)
      return result.ok ? result.value : undefined
    },
    confirmOverwrite
  })

  const retryPendingUploads = async(serverId: string): Promise<void> => {
    const results = await mirror.retryPendingUploads(serverId, null)
    const failures = results.filter((result) => !result.ok)
    for (const failure of failures) {
      if (!failure.ok) notifyAll('error', failure.error.message)
    }
    const uploaded = results.length - failures.length
    if (uploaded > 0) notifyAll('info', tr('sideBar.remote.pendingUploaded', { count: uploaded }))
  }

  /** Closes a session once its queued uploads finish, so no transfer is cut off midway. */
  const disconnectWhenIdle = async(serverId: string): Promise<void> => {
    await mirror.whenIdle(serverId)
    sessions.disconnect(serverId)
  }

  const publishConfig = async(): Promise<SshConfigSnapshot> => {
    const snapshot = await store.snapshot()
    broadcast((window) => window.webContents.send('mt::ssh::config-changed', snapshot))
    return snapshot
  }

  /** Connection settings changes invalidate live sessions that route through the edited server. */
  const disconnectRoutesThrough = async(serverId: string): Promise<void> => {
    const { servers } = await store.data()
    const affected = sessions.connectedServerIds().filter((connectedId) => {
      const chain = resolveJumpChain(servers, connectedId)
      return !chain.ok || chain.value.some((server) => server.id === serverId)
    })
    await Promise.all(affected.map(disconnectWhenIdle))
  }

  const withConfig = async(task: () => Promise<SshResult<unknown>>): Promise<SshResult<SshConfigSnapshot>> => {
    try {
      const result = await task()
      if (!result.ok) return result
      return ok(await publishConfig())
    } catch (error) {
      log.error('SSH settings update failed', error)
      return fail('failed', tr('sideBar.remote.errors.settingsFailed', { reason: errorMessage(error) }))
    }
  }

  const initialDirectory = async(server: SshServerConfig, home: string, serverId: string): Promise<string> => {
    const resolved = resolveRemotePath(server.defaultDirectory, home)
    const session = sessions.get(serverId)
    if (!resolved || !session) return home
    const target = await statRemoteIfExists(session.sftp, resolved).catch(() => null)
    return target?.isDirectory ? resolved : home
  }

  /** Resolves a working copy with saved edits that never reached the server, as the user chooses. */
  const resolveUnsynced = async(
    parent: BrowserWindow | null,
    serverId: string,
    remotePath: string,
    download: DownloadResult
  ): Promise<SshResult<DownloadResult>> => {
    const choice = await chooseUnsyncedAction(parent, remotePath)
    if (choice === 'discard') return mirror.download(serverId, remotePath, { discardLocalChanges: true })
    if (choice === 'upload') {
      const uploaded = await mirror.upload(download.localPath, parent?.id ?? null)
      if (!uploaded.ok) notify(parent, 'error', uploaded.error.message)
    }
    return ok(download)
  }

  ipcMain.handle('mt::ssh::get-config', () => store.snapshot())

  ipcMain.handle('mt::ssh::save-server', async(_event, input: SshServerInput) =>
    withConfig(async() => {
      const before = input?.id ? await store.getServer(input.id) : undefined
      const result = await store.saveServer(input)
      if (result.ok && changesConnection(before, result.value)) await disconnectRoutesThrough(result.value.id)
      return result
    })
  )

  ipcMain.handle('mt::ssh::delete-server', async(_event, serverId: string) =>
    withConfig(async() => {
      if (!isValidId(serverId)) return invalidInput()
      // Queued uploads still need this server's settings and credentials to finish.
      await mirror.whenIdle(serverId)
      const result = await store.deleteServer(serverId)
      if (!result.ok) return result
      sessions.disconnect(serverId)
      await mirror.forgetServer(serverId)
      return result
    })
  )

  ipcMain.handle('mt::ssh::save-bookmark', (_event, input: SshBookmarkInput) =>
    withConfig(() => store.saveBookmark(input))
  )

  ipcMain.handle('mt::ssh::delete-bookmark', (_event, bookmarkId: string) =>
    withConfig(async() => {
      if (!isValidId(bookmarkId)) return invalidInput()
      return store.deleteBookmark(bookmarkId)
    })
  )

  ipcMain.handle(
    'mt::ssh::connect',
    async(event: IpcMainInvokeEvent, serverId: string, secrets?: unknown): Promise<SshResult<SshConnectResult>> => {
      if (!isValidId(serverId)) return invalidInput()
      const server = await store.getServer(serverId)
      if (!server) return fail('not-found', tr('sideBar.remote.errors.serverMissing'))
      const parent = BrowserWindow.fromWebContents(event.sender)
      const result = await sessions.connect(serverId, sanitizeOneTimeSecrets(secrets), parent)
      if (!result.ok) return result
      const home = result.value.homeDirectory
      return ok({ homeDirectory: home, initialDirectory: await initialDirectory(server, home, serverId) })
    }
  )

  ipcMain.handle('mt::ssh::disconnect', async(_event, serverId: string) => {
    if (isValidId(serverId)) await disconnectWhenIdle(serverId)
  })

  ipcMain.handle('mt::ssh::connected-servers', () => sessions.connectedServerIds())

  ipcMain.handle(
    'mt::ssh::list-directory',
    async(_event, serverId: string, remotePath: string): Promise<SshResult<SshRemoteEntry[]>> => {
      const directory = normalizeRemotePath(remotePath)
      if (!isValidId(serverId) || !directory) return invalidInput()
      const session = sessions.get(serverId)
      if (!session) return fail('not-connected', tr('sideBar.remote.errors.notConnected'))
      try {
        return ok(await listRemoteDirectory(session.sftp, directory))
      } catch (error) {
        return fail('failed', tr('sideBar.remote.errors.listFailed', { path: directory, reason: errorMessage(error) }))
      }
    }
  )

  ipcMain.handle('mt::ssh::open-file', async(event, serverId: string, remotePath: string): Promise<SshResult<void>> => {
    const filePath = normalizeRemotePath(remotePath)
    if (!isValidId(serverId) || !filePath) return invalidInput()
    if (!hasSupportedDocumentExtension(filePath)) return fail('invalid-input', tr('sideBar.remote.errors.notMarkdown'))
    const editor = getEditorForWebContents(event.sender)
    if (!editor) return fail('failed', tr('sideBar.remote.errors.noEditor'))
    const parent = BrowserWindow.fromWebContents(event.sender)
    const downloaded = await mirror.download(serverId, filePath)
    if (!downloaded.ok) return downloaded
    const result = downloaded.value.hasUnsyncedChanges
      ? await resolveUnsynced(parent, serverId, filePath, downloaded.value)
      : downloaded
    if (!result.ok) return result
    editor.openTab(result.value.localPath, {}, true)
    return ok(undefined)
  })

  ipcMain.handle('mt::ssh::list-config-hosts', async(): Promise<SshResult<SshConfigHost[]>> => {
    try {
      const environment = nodeReaderEnvironment()
      const config = await readSshConfig(nodeConfigFileSystem, environment)
      return ok(await listConfigHosts(config, environment, (await store.data()).servers))
    } catch (error) {
      log.error('Reading ~/.ssh/config failed', error)
      return fail('failed', tr('sideBar.remote.errors.sshConfigFailed', { reason: errorMessage(error) }))
    }
  })

  ipcMain.handle(
    'mt::ssh::import-config-host',
    async(_event, alias: unknown): Promise<SshResult<SshConfigImportResult>> => {
      if (typeof alias !== 'string' || !alias) return invalidInput()
      try {
        const environment = nodeReaderEnvironment()
        const config = await readSshConfig(nodeConfigFileSystem, environment)
        const imported = await importConfigHost(config, environment, alias, {
          servers: async() => (await store.data()).servers,
          saveServer: (input) => store.saveServer(input)
        })
        if (!imported.ok) return imported
        return ok({ ...imported.value, snapshot: await publishConfig() })
      } catch (error) {
        log.error('Importing from ~/.ssh/config failed', error)
        return fail('failed', tr('sideBar.remote.errors.sshConfigFailed', { reason: errorMessage(error) }))
      }
    }
  )

  ipcMain.handle('mt::ssh::choose-private-key', async(event) => {
    const parent = BrowserWindow.fromWebContents(event.sender)
    const options = {
      title: tr('sideBar.remote.form.choosePrivateKey'),
      properties: ['openFile' as const, 'showHiddenFiles' as const]
    }
    const result = parent ? await dialog.showOpenDialog(parent, options) : await dialog.showOpenDialog(options)
    return result.canceled ? null : (result.filePaths[0] ?? null)
  })

  onInternalChannel('window-file-saved', (windowId: number, pathname: string) => {
    void mirror.upload(pathname, windowId).then((result) => {
      if (result.ok) return
      log.warn('SSH upload failed', result.error)
      notify(windowById(windowId), 'error', result.error.message)
    })
  })

  // Saves made while closing the last window start uploads that must finish before exit.
  let hasWaitedForUploads = false
  app.on('will-quit', (event) => {
    if (mirror.isBusy && !hasWaitedForUploads) {
      event.preventDefault()
      hasWaitedForUploads = true
      void Promise.race([mirror.whenIdle(), delay(QUIT_UPLOAD_TIMEOUT_MS)]).finally(() => app.quit())
      return
    }
    sessions.disconnectAll()
  })
}
