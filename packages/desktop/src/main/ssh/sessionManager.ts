import { readFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { utils } from 'ssh2'
import type { BrowserWindow } from 'electron'
import type {
  SshConnectionStatus,
  SshOneTimeSecrets,
  SshResult,
  SshServerConfig,
  SshServerSecretsInput
} from '@shared/types/ssh'
import type { SshConfigStore, SshSecretKind } from './configStore'
import { SshHopError, type SshSession, openSession, type SshHopAuth } from './connection'
import { errorMessage, tr } from './messages'
import { fail, knownHostKey, ok, resolveJumpChain } from './validation'

export interface HostKeyPrompter {
  confirmNewHost(parent: BrowserWindow | null, server: SshServerConfig, fingerprint: string): Promise<boolean>
  confirmChangedHost(
    parent: BrowserWindow | null,
    server: SshServerConfig,
    fingerprint: string,
    previousFingerprint: string
  ): Promise<boolean>
}

const ENCRYPTED_KEY_PATTERN = /passphrase|encrypt|decrypt/i

const expandHome = (value: string): string =>
  value === '~' || value.startsWith('~/') || value.startsWith('~\\')
    ? path.join(os.homedir(), value.slice(1))
    : value

const WINDOWS_OPENSSH_AGENT_PIPE = '\\\\.\\pipe\\openssh-ssh-agent'

/** Prefers an explicit agent socket; on Windows falls back to the built-in OpenSSH agent. */
export const agentSocket = (platform: NodeJS.Platform, env: NodeJS.ProcessEnv): string | undefined => {
  if (env.SSH_AUTH_SOCK) return env.SSH_AUTH_SOCK
  return platform === 'win32' ? WINDOWS_OPENSSH_AGENT_PIPE : undefined
}

export class SshSessionManager {
  private readonly _sessions = new Map<string, SshSession>()
  private readonly _pending = new Map<string, Promise<SshResult<SshSession>>>()
  // Bumped by disconnect, so an attempt started with outdated settings is discarded.
  private readonly _generations = new Map<string, number>()

  constructor(
    private readonly _store: SshConfigStore,
    private readonly _prompter: HostKeyPrompter,
    private readonly _onStatus: (serverId: string, status: SshConnectionStatus) => void
  ) {}

  get(serverId: string): SshSession | undefined {
    const session = this._sessions.get(serverId)
    return session && !session.isClosed ? session : undefined
  }

  connectedServerIds(): string[] {
    return [...this._sessions.keys()]
  }

  /** Reuses a live session; concurrent requests for one server share a single attempt. */
  connect(
    serverId: string,
    secrets: SshOneTimeSecrets = {},
    parent: BrowserWindow | null = null
  ): Promise<SshResult<SshSession>> {
    const existing = this.get(serverId)
    if (existing) return Promise.resolve(ok(existing))
    const pending = this._pending.get(serverId)
    if (pending) return pending
    const attempt = this._connect(serverId, secrets, parent).finally(() => this._pending.delete(serverId))
    this._pending.set(serverId, attempt)
    return attempt
  }

  disconnect(serverId: string): void {
    this._generations.set(serverId, (this._generations.get(serverId) ?? 0) + 1)
    this._sessions.get(serverId)?.close()
  }

  disconnectAll(): void {
    for (const serverId of new Set([...this._sessions.keys(), ...this._pending.keys()])) this.disconnect(serverId)
  }

  private async _connect(
    serverId: string,
    secrets: SshOneTimeSecrets,
    parent: BrowserWindow | null
  ): Promise<SshResult<SshSession>> {
    const generation = this._generations.get(serverId) ?? 0
    const { servers } = await this._store.data()
    const chain = resolveJumpChain(servers, serverId)
    if (!chain.ok) return chain
    const auths = new Map<string, SshHopAuth>()
    for (const server of chain.value) {
      const auth = await this._resolveAuth(server, secrets[server.id] ?? {})
      if (!auth.ok) return auth
      auths.set(server.id, auth.value)
    }
    // Hops whose encrypted key was skipped in favor of the agent; a rejection means the key is needed.
    const agentInsteadOfKey = new Set(
      chain.value.filter((server) => server.authMethod === 'privateKey' && !auths.get(server.id)?.privateKey).map((server) => server.id)
    )
    try {
      const session = await openSession(
        chain.value,
        (server) => auths.get(server.id) ?? {},
        (server, fingerprint) => this._verifyHostKey(parent, server, fingerprint)
      )
      if ((this._generations.get(serverId) ?? 0) !== generation) {
        session.close()
        return fail('failed', tr('sideBar.remote.errors.connectionCanceled'))
      }
      this._sessions.set(serverId, session)
      session.onClose(() => {
        if (this._sessions.get(serverId) !== session) return
        this._sessions.delete(serverId)
        this._onStatus(serverId, 'disconnected')
      })
      this._onStatus(serverId, 'connected')
      return ok(session)
    } catch (error) {
      return this._connectFailure(error, agentInsteadOfKey)
    }
  }

  private _connectFailure(error: unknown, agentInsteadOfKey: ReadonlySet<string>): SshResult<never> {
    if (!(error instanceof SshHopError)) return fail('failed', errorMessage(error))
    const { server } = error
    if (error.reason === 'host-key-rejected')
      return fail('host-key-rejected', tr('sideBar.remote.errors.hostKeyRejected', { name: server.name }))
    if (error.reason === 'authentication' && server.authMethod === 'password') {
      return fail('missing-secret', tr('sideBar.remote.errors.authenticationFailed', { name: server.name }), {
        serverId: server.id,
        secret: 'password'
      })
    }
    if (error.reason === 'authentication' && agentInsteadOfKey.has(server.id)) {
      return fail('missing-secret', tr('sideBar.remote.errors.passphraseRequired', { name: server.name }), {
        serverId: server.id,
        secret: 'passphrase'
      })
    }
    if (error.reason === 'authentication')
      return fail('failed', tr('sideBar.remote.errors.authenticationFailed', { name: server.name }))
    return fail('failed', `${server.name}: ${error.message}`)
  }

  private async _storedSecret(serverId: string, kind: SshSecretKind): Promise<string | undefined> {
    // Without a usable keychain the user is asked for the secret instead.
    const value = await this._store.getSecret(serverId, kind).catch(() => null)
    return value ?? undefined
  }

  private async _resolveAuth(
    server: SshServerConfig,
    oneTime: SshServerSecretsInput
  ): Promise<SshResult<SshHopAuth>> {
    const missing = (secret: SshSecretKind, key: string): SshResult<never> =>
      fail('missing-secret', tr(key, { name: server.name }), { serverId: server.id, secret })

    const agent = server.agentSocketPath ? expandHome(server.agentSocketPath) : agentSocket(process.platform, process.env)
    if (server.authMethod === 'agent')
      return agent ? ok({ agent }) : fail('failed', tr('sideBar.remote.errors.agentUnavailable'))
    if (server.authMethod === 'password') {
      const password = oneTime.password || (await this._storedSecret(server.id, 'password'))
      return password ? ok({ password }) : missing('password', 'sideBar.remote.errors.passwordRequired')
    }

    const keyPath = expandHome(server.privateKeyPath)
    let privateKey: Buffer
    try {
      privateKey = await readFile(keyPath)
    } catch (error) {
      return fail('invalid-input', tr('sideBar.remote.errors.keyUnreadable', { path: keyPath, reason: errorMessage(error) }))
    }
    const passphrase = oneTime.passphrase || (await this._storedSecret(server.id, 'passphrase'))
    const parsed = utils.parseKey(privateKey, passphrase)
    const isLockedKey = parsed instanceof Error && ENCRYPTED_KEY_PATTERN.test(parsed.message)
    // Like OpenSSH, try the agent before asking for a passphrase: it often holds this key already.
    if (isLockedKey && !passphrase && agent) return ok({ agent })
    if (parsed instanceof Error) {
      return isLockedKey
        ? missing('passphrase', 'sideBar.remote.errors.passphraseRequired')
        : fail('invalid-input', tr('sideBar.remote.errors.keyUnsupported', { reason: parsed.message }))
    }
    // ssh2 tries the key first and then the agent, as OpenSSH would.
    return ok({ privateKey, passphrase, agent })
  }

  private async _verifyHostKey(
    parent: BrowserWindow | null,
    server: SshServerConfig,
    fingerprint: string
  ): Promise<boolean> {
    const key = knownHostKey(server.host, server.port)
    const known = await this._store.getKnownHost(key)
    if (known === fingerprint) return true
    const accepted = known
      ? await this._prompter.confirmChangedHost(parent, server, fingerprint, known)
      : await this._prompter.confirmNewHost(parent, server, fingerprint)
    if (!accepted) return false
    await this._store.setKnownHost(key, fingerprint)
    return true
  }
}
