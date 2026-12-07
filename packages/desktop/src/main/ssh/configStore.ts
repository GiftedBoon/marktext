import keytar from 'keytar'
import { AtomicJsonFile } from '../applicationState/atomicJsonFile'
import type {
  SshBookmark,
  SshBookmarkInput,
  SshConfigSnapshot,
  SshResult,
  SshServerConfig,
  SshServerInput,
  SshServerSecretsInput,
  SshServerView
} from '@shared/types/ssh'
import { SerialQueue } from './serialQueue'
import { fail, isValidId, normalizeRemotePath, ok, validateBookmarkInput, validateServerInput } from './validation'

export type SshSecretKind = keyof SshServerSecretsInput

export interface SshSecretVault {
  get(account: string): Promise<string | null>
  set(account: string, value: string): Promise<void>
  remove(account: string): Promise<void>
}

export interface SshStoreData {
  version: 1
  servers: SshServerConfig[]
  bookmarks: SshBookmark[]
  // OpenSSH-style host key (see knownHostKey) → SHA256 fingerprint accepted by the user.
  knownHosts: Record<string, string>
}

const KEYCHAIN_SERVICE = 'marktext-ssh'
const SECRET_KINDS: readonly SshSecretKind[] = ['password', 'passphrase']

export const keytarVault: SshSecretVault = {
  get: (account) => keytar.getPassword(KEYCHAIN_SERVICE, account),
  set: (account, value) => keytar.setPassword(KEYCHAIN_SERVICE, account, value),
  remove: async(account) => {
    await keytar.deletePassword(KEYCHAIN_SERVICE, account)
  }
}

const secretAccount = (serverId: string, kind: SshSecretKind): string => `${serverId}:${kind}`

export const createEmptyStore = (): SshStoreData => ({
  version: 1,
  servers: [],
  bookmarks: [],
  knownHosts: {}
})

const isRecord = (value: unknown): value is Record<string, unknown> =>
  !!value && typeof value === 'object' && !Array.isArray(value)

const parseServer = (value: unknown): SshServerConfig | null => {
  if (!isRecord(value) || !isValidId(value.id)) return null
  // Jump references are checked against the full server list after every entry is parsed.
  const parsed = validateServerInput(
    { ...(value as unknown as SshServerInput), id: '', jumpServerId: null },
    [],
    () => value.id as string
  )
  if (!parsed.ok) return null
  return { ...parsed.value, jumpServerId: isValidId(value.jumpServerId) ? value.jumpServerId : null }
}

const parseBookmark = (value: unknown): SshBookmark | null => {
  if (!isRecord(value) || !isValidId(value.id) || !isValidId(value.serverId)) return null
  const label = typeof value.label === 'string' ? value.label.trim() : ''
  const remotePath = typeof value.path === 'string' ? normalizeRemotePath(value.path) : null
  if (!label || !remotePath) return null
  return { id: value.id, label, serverId: value.serverId, path: remotePath }
}

/** Drops individually invalid entries; a structurally invalid file is rejected and left untouched. */
export const parseStoreData = (value: unknown): SshStoreData => {
  if (!isRecord(value) || value.version !== 1) throw new Error('Unsupported SSH settings file')
  const servers = (Array.isArray(value.servers) ? value.servers : [])
    .map(parseServer)
    .filter((server): server is SshServerConfig => server !== null)
  const serverIds = new Set(servers.map((server) => server.id))
  const linkedServers = servers.map((server) =>
    server.jumpServerId && !serverIds.has(server.jumpServerId) ? { ...server, jumpServerId: null } : server
  )
  const bookmarks = (Array.isArray(value.bookmarks) ? value.bookmarks : [])
    .map(parseBookmark)
    .filter((bookmark): bookmark is SshBookmark => bookmark !== null && serverIds.has(bookmark.serverId))
  const knownHosts = Object.fromEntries(
    Object.entries(isRecord(value.knownHosts) ? value.knownHosts : {}).filter(
      (entry): entry is [string, string] => typeof entry[1] === 'string'
    )
  )
  return { version: 1, servers: linkedServers, bookmarks, knownHosts }
}

export class SshConfigStore {
  private readonly _file: AtomicJsonFile<SshStoreData>
  private _data: SshStoreData | null = null
  private readonly _mutations = new SerialQueue()

  constructor(
    filePath: string,
    private readonly _vault: SshSecretVault,
    private readonly _createId: () => string
  ) {
    this._file = new AtomicJsonFile(filePath, parseStoreData, createEmptyStore)
  }

  async data(): Promise<SshStoreData> {
    if (!this._data) {
      const result = await this._file.load()
      this._data = result.value
    }
    return this._data
  }

  /** Mutations read the latest committed data, so concurrent edits cannot drop each other. */
  private _mutate<T>(change: (current: SshStoreData) => Promise<T>): Promise<T> {
    return this._mutations.run(async() => change(await this.data()))
  }

  private async _commit(next: SshStoreData): Promise<void> {
    await this._file.write(next)
    this._data = next
  }

  async getServer(id: string): Promise<SshServerConfig | undefined> {
    return (await this.data()).servers.find((server) => server.id === id)
  }

  async getSecret(serverId: string, kind: SshSecretKind): Promise<string | null> {
    return this._vault.get(secretAccount(serverId, kind))
  }

  async snapshot(): Promise<SshConfigSnapshot> {
    const { servers, bookmarks } = await this.data()
    const views = await Promise.all(servers.map((server) => this._view(server)))
    return { servers: views, bookmarks }
  }

  private async _view(server: SshServerConfig): Promise<SshServerView> {
    const [password, passphrase] = await Promise.all(
      SECRET_KINDS.map((kind) => this.getSecret(server.id, kind).catch(() => null))
    )
    return { ...server, hasPassword: !!password, hasPassphrase: !!passphrase }
  }

  saveServer(input: SshServerInput): Promise<SshResult<SshServerConfig>> {
    return this._mutate(async(current) => {
      const result = validateServerInput(input, current.servers, this._createId)
      if (!result.ok) return result
      const server = result.value
      const exists = current.servers.some((item) => item.id === server.id)
      const servers = exists
        ? current.servers.map((item) => (item.id === server.id ? server : item))
        : [...current.servers, server]
      await this._commit({ ...current, servers })
      await this._applySecrets(server.id, input.secrets ?? {})
      return ok(server)
    })
  }

  private async _applySecrets(serverId: string, secrets: SshServerSecretsInput): Promise<void> {
    for (const kind of SECRET_KINDS) {
      const value = secrets[kind]
      if (typeof value !== 'string') continue
      const account = secretAccount(serverId, kind)
      if (value === '') await this._vault.remove(account)
      else await this._vault.set(account, value)
    }
  }

  deleteServer(id: string): Promise<SshResult<void>> {
    return this._mutate(async(current) => {
      if (!current.servers.some((server) => server.id === id)) return fail('not-found', 'Server no longer exists.')
      const dependent = current.servers.find((server) => server.jumpServerId === id)
      if (dependent)
        return fail('invalid-input', `"${dependent.name}" uses this server as its jump host.`)
      await this._commit({
        ...current,
        servers: current.servers.filter((server) => server.id !== id),
        bookmarks: current.bookmarks.filter((bookmark) => bookmark.serverId !== id)
      })
      await this._applySecrets(id, { password: '', passphrase: '' })
      return ok(undefined)
    })
  }

  saveBookmark(input: SshBookmarkInput): Promise<SshResult<SshBookmark>> {
    return this._mutate(async(current) => {
      const result = validateBookmarkInput(input, current.servers, current.bookmarks, this._createId)
      if (!result.ok) return result
      const bookmark = result.value
      const exists = current.bookmarks.some((item) => item.id === bookmark.id)
      const bookmarks = exists
        ? current.bookmarks.map((item) => (item.id === bookmark.id ? bookmark : item))
        : [...current.bookmarks, bookmark]
      await this._commit({ ...current, bookmarks })
      return ok(bookmark)
    })
  }

  deleteBookmark(id: string): Promise<SshResult<void>> {
    return this._mutate(async(current) => {
      if (!current.bookmarks.some((bookmark) => bookmark.id === id))
        return fail('not-found', 'Bookmark no longer exists.')
      await this._commit({ ...current, bookmarks: current.bookmarks.filter((bookmark) => bookmark.id !== id) })
      return ok(undefined)
    })
  }

  async getKnownHost(key: string): Promise<string | undefined> {
    return (await this.data()).knownHosts[key]
  }

  setKnownHost(key: string, fingerprint: string): Promise<void> {
    return this._mutate(async(current) => {
      await this._commit({ ...current, knownHosts: { ...current.knownHosts, [key]: fingerprint } })
    })
  }
}
