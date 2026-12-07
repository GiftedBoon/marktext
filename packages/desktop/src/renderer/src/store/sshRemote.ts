import { computed, ref } from 'vue'
import { defineStore } from 'pinia'
import { ElMessageBox } from 'element-plus'
import notice from '../services/notification'
import { t } from '../i18n'
import type {
  SshConfigHost,
  SshBookmark,
  SshBookmarkInput,
  SshConfigSnapshot,
  SshConnectResult,
  SshError,
  SshOneTimeSecrets,
  SshRemoteEntry,
  SshResult,
  SshServerInput
} from '@shared/types/ssh'

// Each hop of a jump chain may need a secret, and a mistyped one asks again.
const MAX_SECRET_PROMPTS = 6

const parentDirectory = (directory: string): string => {
  const trimmed = directory.replace(/\/+$/, '')
  const index = trimmed.lastIndexOf('/')
  return index <= 0 ? '/' : trimmed.slice(0, index)
}

export const useSshRemoteStore = defineStore('sshRemote', () => {
  const config = ref<SshConfigSnapshot>({ servers: [], bookmarks: [] })
  const connectedIds = ref<string[]>([])
  // Concrete Host aliases from ~/.ssh/config, refreshed whenever the server list is shown.
  const configHosts = ref<SshConfigHost[]>([])
  const connectingId = ref<string | null>(null)
  const currentServerId = ref<string | null>(null)
  // Last browsed directory per server, so switching servers returns to where the user was.
  const directories = ref<Record<string, string>>({})
  const homeDirectories = ref<Record<string, string>>({})
  // Bumped to make the lazy tree reload from the current directory.
  const treeRevision = ref(0)
  let isListening = false

  const ipc = window.electron.ipcRenderer

  const currentServer = computed(() => config.value.servers.find((server) => server.id === currentServerId.value))
  const isCurrentConnected = computed(() => !!currentServerId.value && connectedIds.value.includes(currentServerId.value))
  const currentDirectory = computed(() =>
    currentServerId.value ? (directories.value[currentServerId.value] ?? '') : ''
  )

  function reportError(error: Pick<SshError, 'message'>): void {
    notice.notify({ title: t('sideBar.remote.title'), type: 'error', message: error.message }).catch(() => {})
  }

  function applyConfig(snapshot: SshConfigSnapshot): void {
    config.value = snapshot
    const known = new Set(snapshot.servers.map((server) => server.id))
    if (currentServerId.value && !known.has(currentServerId.value))
      currentServerId.value = snapshot.servers[0]?.id ?? null
    if (!currentServerId.value) currentServerId.value = snapshot.servers[0]?.id ?? null
  }

  function setStatus(serverId: string, connected: boolean): void {
    const others = connectedIds.value.filter((id) => id !== serverId)
    connectedIds.value = connected ? [...others, serverId] : others
  }

  async function initialize(): Promise<void> {
    if (!isListening) {
      isListening = true
      ipc.on('mt::ssh::config-changed', (_event, snapshot) => applyConfig(snapshot))
      ipc.on('mt::ssh::status-changed', (_event, serverId, status) => setStatus(serverId, status === 'connected'))
    }
    const [snapshot, connected] = await Promise.all([
      ipc.invoke('mt::ssh::get-config'),
      ipc.invoke('mt::ssh::connected-servers')
    ])
    applyConfig(snapshot)
    connectedIds.value = connected
    await loadConfigHosts()
  }

  async function loadConfigHosts(): Promise<void> {
    const result = await ipc.invoke('mt::ssh::list-config-hosts')
    if (result.ok) configHosts.value = result.value
    else reportError(result.error)
  }

  /** Adds a ~/.ssh/config host (and any jump hosts it needs) as servers; resolves to its server id. */
  async function importConfigHost(alias: string): Promise<string | null> {
    const result = await ipc.invoke('mt::ssh::import-config-host', alias)
    if (!result.ok) {
      reportError(result.error)
      return null
    }
    applyConfig(result.value.snapshot)
    if (result.value.createdNames.length > 0) {
      const message = t('sideBar.remote.sshConfig.imported', { names: result.value.createdNames.join(', ') })
      notice.notify({ title: t('sideBar.remote.title'), type: 'primary', message }).catch(() => {})
    }
    void loadConfigHosts()
    return result.value.serverId
  }

  async function connectConfigHost(alias: string): Promise<void> {
    const serverId = await importConfigHost(alias)
    if (!serverId) return
    selectServer(serverId)
    await connect(serverId)
  }

  function isConnected(serverId: string): boolean {
    return connectedIds.value.includes(serverId)
  }

  function selectServer(serverId: string): void {
    currentServerId.value = serverId
    treeRevision.value++
  }

  function navigate(directory: string): void {
    const serverId = currentServerId.value
    if (!serverId || !directory.startsWith('/')) return
    directories.value = { ...directories.value, [serverId]: directory }
    treeRevision.value++
  }

  function navigateUp(): void {
    if (currentDirectory.value) navigate(parentDirectory(currentDirectory.value))
  }

  function navigateHome(): void {
    const home = currentServerId.value ? homeDirectories.value[currentServerId.value] : undefined
    if (home) navigate(home)
  }

  function refresh(): void {
    treeRevision.value++
  }

  function applyConnected(serverId: string, result: SshConnectResult): void {
    setStatus(serverId, true)
    homeDirectories.value = { ...homeDirectories.value, [serverId]: result.homeDirectory }
    currentServerId.value = serverId
    navigate(result.initialDirectory)
  }

  async function promptSecret(error: SshError): Promise<string | null> {
    const server = config.value.servers.find((item) => item.id === error.serverId)
    const label = error.secret === 'passphrase' ? t('sideBar.remote.form.passphrase') : t('sideBar.remote.form.password')
    try {
      const { value } = await ElMessageBox.prompt(error.message, server?.name ?? t('sideBar.remote.title'), {
        inputType: 'password',
        inputPlaceholder: label,
        confirmButtonText: t('sideBar.remote.connect'),
        cancelButtonText: t('dialog.cancel')
      })
      return value || null
    } catch {
      return null
    }
  }

  /** Connects with stored credentials and asks for any secret that is missing or rejected. */
  async function connect(serverId: string): Promise<void> {
    if (connectingId.value) return
    connectingId.value = serverId
    try {
      let secrets: SshOneTimeSecrets = {}
      for (let attempt = 0; attempt < MAX_SECRET_PROMPTS; attempt++) {
        const result = await ipc.invoke('mt::ssh::connect', serverId, secrets)
        if (result.ok) {
          applyConnected(serverId, result.value)
          return
        }
        const { error } = result
        if (error.code !== 'missing-secret' || !error.serverId || !error.secret) {
          reportError(error)
          return
        }
        const value = await promptSecret(error)
        if (value === null) return
        secrets = { ...secrets, [error.serverId]: { ...secrets[error.serverId], [error.secret]: value } }
      }
    } finally {
      connectingId.value = null
    }
  }

  async function disconnect(serverId: string): Promise<void> {
    await ipc.invoke('mt::ssh::disconnect', serverId)
    setStatus(serverId, false)
  }

  /** Lists a directory of the current server; failures are reported and yield no entries. */
  async function listDirectory(directory: string): Promise<SshRemoteEntry[]> {
    const serverId = currentServerId.value
    if (!serverId) return []
    const result = await ipc.invoke('mt::ssh::list-directory', serverId, directory)
    if (result.ok) return result.value
    reportError(result.error)
    if (result.error.code === 'not-connected') setStatus(serverId, false)
    return []
  }

  async function openFile(entry: SshRemoteEntry): Promise<void> {
    const serverId = currentServerId.value
    if (!serverId) return
    const result = await ipc.invoke('mt::ssh::open-file', serverId, entry.path)
    if (!result.ok) reportError(result.error)
  }

  async function openBookmark(bookmark: SshBookmark): Promise<void> {
    if (!isConnected(bookmark.serverId)) await connect(bookmark.serverId)
    if (!isConnected(bookmark.serverId)) return
    currentServerId.value = bookmark.serverId
    navigate(bookmark.path)
  }

  async function applyConfigResult(request: Promise<SshResult<SshConfigSnapshot>>): Promise<SshResult<SshConfigSnapshot>> {
    const result = await request
    if (result.ok) applyConfig(result.value)
    else reportError(result.error)
    return result
  }

  function saveServer(input: SshServerInput): Promise<SshResult<SshConfigSnapshot>> {
    return applyConfigResult(ipc.invoke('mt::ssh::save-server', input))
  }

  async function deleteServer(serverId: string): Promise<void> {
    await applyConfigResult(ipc.invoke('mt::ssh::delete-server', serverId))
  }

  async function saveBookmark(input: SshBookmarkInput): Promise<void> {
    await applyConfigResult(ipc.invoke('mt::ssh::save-bookmark', input))
  }

  async function deleteBookmark(bookmarkId: string): Promise<void> {
    await applyConfigResult(ipc.invoke('mt::ssh::delete-bookmark', bookmarkId))
  }

  return {
    config,
    configHosts,
    loadConfigHosts,
    importConfigHost,
    connectConfigHost,
    connectedIds,
    connectingId,
    currentServerId,
    currentServer,
    currentDirectory,
    isCurrentConnected,
    treeRevision,
    initialize,
    isConnected,
    selectServer,
    navigate,
    navigateUp,
    navigateHome,
    refresh,
    connect,
    disconnect,
    listDirectory,
    openFile,
    openBookmark,
    saveServer,
    deleteServer,
    saveBookmark,
    deleteBookmark
  }
})
