import { BrowserWindow, dialog, type MessageBoxOptions } from 'electron'
import type { MirrorTarget } from './mirror'
import { tr } from './messages'
import type { HostKeyPrompter } from './sessionManager'

export type UnsyncedChoice = 'upload' | 'discard' | 'open-local'

const UNSYNCED_CHOICES: readonly UnsyncedChoice[] = ['open-local', 'upload', 'discard']

export const showMessageBox = async(parent: BrowserWindow | null, options: MessageBoxOptions): Promise<number> => {
  const result = parent && !parent.isDestroyed()
    ? await dialog.showMessageBox(parent, options)
    : await dialog.showMessageBox(options)
  return result.response
}

export const windowById = (windowId: number | null): BrowserWindow | null =>
  windowId === null ? null : BrowserWindow.fromId(windowId)

export const hostKeyPrompter: HostKeyPrompter = {
  async confirmNewHost(parent, server, fingerprint) {
    const response = await showMessageBox(parent, {
      type: 'question',
      buttons: [tr('sideBar.remote.hostKey.trust'), tr('dialog.cancel')],
      defaultId: 0,
      cancelId: 1,
      message: tr('sideBar.remote.hostKey.newMessage', { name: server.name }),
      detail: tr('sideBar.remote.hostKey.newDetail', { host: `${server.host}:${server.port}`, fingerprint })
    })
    return response === 0
  },
  async confirmChangedHost(parent, server, fingerprint, previousFingerprint) {
    const response = await showMessageBox(parent, {
      type: 'warning',
      buttons: [tr('dialog.cancel'), tr('sideBar.remote.hostKey.replace')],
      defaultId: 0,
      cancelId: 0,
      message: tr('sideBar.remote.hostKey.changedMessage', { name: server.name }),
      detail: tr('sideBar.remote.hostKey.changedDetail', {
        host: `${server.host}:${server.port}`,
        previous: previousFingerprint,
        fingerprint
      })
    })
    return response === 1
  }
}

export const confirmOverwrite = async(target: MirrorTarget, windowId: number | null): Promise<boolean> => {
  const response = await showMessageBox(windowById(windowId), {
    type: 'warning',
    buttons: [tr('sideBar.remote.overwrite.confirm'), tr('dialog.cancel')],
    defaultId: 1,
    cancelId: 1,
    message: tr('sideBar.remote.overwrite.message', { path: target.remotePath }),
    detail: tr('sideBar.remote.overwrite.detail')
  })
  return response === 0
}

/** Asks what to do with a working copy whose saved edits never reached the server. */
export const chooseUnsyncedAction = async(parent: BrowserWindow | null, remotePath: string): Promise<UnsyncedChoice> => {
  const response = await showMessageBox(parent, {
    type: 'warning',
    buttons: [
      tr('sideBar.remote.unsynced.openLocal'),
      tr('sideBar.remote.unsynced.upload'),
      tr('sideBar.remote.unsynced.discard')
    ],
    defaultId: 0,
    cancelId: 0,
    message: tr('sideBar.remote.unsynced.message', { path: remotePath }),
    detail: tr('sideBar.remote.unsynced.detail')
  })
  return UNSYNCED_CHOICES[response] ?? 'open-local'
}
