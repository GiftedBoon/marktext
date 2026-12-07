import path from 'node:path'
import type {
  SshAuthMethod,
  SshOneTimeSecrets,
  SshBookmark,
  SshBookmarkInput,
  SshError,
  SshResult,
  SshServerConfig,
  SshServerInput
} from '@shared/types/ssh'

const AUTH_METHODS: readonly SshAuthMethod[] = ['password', 'privateKey', 'agent']
const DEFAULT_SSH_PORT = 22
const MAX_PORT = 65535
const MAX_NAME_LENGTH = 100
const MAX_FIELD_LENGTH = 1024
const ID_PATTERN = /^[A-Za-z0-9-]{1,64}$/
// Hostnames, IPv4 and bracket-free IPv6 literals; whitespace and URL syntax are rejected.
const HOST_PATTERN = /^[A-Za-z0-9._:%-]+$/
const USERNAME_PATTERN = /^[^\s:@/]+$/
// eslint-disable-next-line no-control-regex
const CONTROL_CHARACTERS = /[\u0000-\u001f\u007f]/

export const ok = <T>(value: T): SshResult<T> => ({ ok: true, value })
export const fail = <T = never>(
  code: SshError['code'],
  message: string,
  extra: Partial<SshError> = {}
): SshResult<T> => ({ ok: false, error: { ...extra, code, message } })

export const isValidId = (value: unknown): value is string =>
  typeof value === 'string' && ID_PATTERN.test(value)

const text = (value: unknown): string => (typeof value === 'string' ? value.trim() : '')

/**
 * Normalizes an absolute remote POSIX path. Returns null for relative paths
 * or paths containing control characters, which no SFTP server should accept.
 */
export const normalizeRemotePath = (value: string): string | null => {
  if (typeof value !== 'string' || !value.startsWith('/') || CONTROL_CHARACTERS.test(value))
    return null
  const normalized = path.posix.normalize(value)
  return normalized.length > 1 && normalized.endsWith('/') ? normalized.slice(0, -1) : normalized
}

/** Resolves `~`, `~/…` and relative paths against the remote login directory. */
export const resolveRemotePath = (value: string, homeDirectory: string): string | null => {
  const trimmed = value.trim()
  if (!trimmed || trimmed === '~') return normalizeRemotePath(homeDirectory)
  if (trimmed.startsWith('~/')) return normalizeRemotePath(path.posix.join(homeDirectory, trimmed.slice(2)))
  if (!trimmed.startsWith('/')) return normalizeRemotePath(path.posix.join(homeDirectory, trimmed))
  return normalizeRemotePath(trimmed)
}

/** Accepts the forms resolveRemotePath understands; empty means the login directory. */
const isValidDirectoryInput = (value: string): boolean =>
  value === '' || (!CONTROL_CHARACTERS.test(value) && value.length <= MAX_FIELD_LENGTH)

export const validateServerInput = (
  input: SshServerInput,
  existing: readonly SshServerConfig[],
  createId: () => string
): SshResult<SshServerConfig> => {
  if (!input || typeof input !== 'object') return fail('invalid-input', 'Invalid server settings.')
  const name = text(input.name)
  const host = text(input.host)
  const username = text(input.username)
  const privateKeyPath = text(input.privateKeyPath)
  const agentSocketPath = text(input.agentSocketPath)
  const defaultDirectory = text(input.defaultDirectory)
  const port = input.port === undefined || input.port === null ? DEFAULT_SSH_PORT : Number(input.port)
  const jumpServerId = input.jumpServerId ? String(input.jumpServerId) : null

  if (!name || name.length > MAX_NAME_LENGTH) return fail('invalid-input', 'Server name is required.')
  if (!host || host.length > 255 || !HOST_PATTERN.test(host))
    return fail('invalid-input', 'Host is not a valid hostname or IP address.')
  if (!Number.isInteger(port) || port < 1 || port > MAX_PORT)
    return fail('invalid-input', 'Port must be between 1 and 65535.')
  if (!username || username.length > 255 || !USERNAME_PATTERN.test(username))
    return fail('invalid-input', 'Username is required.')
  if (!AUTH_METHODS.includes(input.authMethod))
    return fail('invalid-input', 'Unknown authentication method.')
  if (input.authMethod === 'privateKey' && !privateKeyPath)
    return fail('invalid-input', 'A private key file is required.')
  if (privateKeyPath.length > MAX_FIELD_LENGTH || CONTROL_CHARACTERS.test(privateKeyPath))
    return fail('invalid-input', 'Private key path is invalid.')
  if (agentSocketPath.length > MAX_FIELD_LENGTH || CONTROL_CHARACTERS.test(agentSocketPath))
    return fail('invalid-input', 'Agent socket path is invalid.')
  if (!isValidDirectoryInput(defaultDirectory))
    return fail('invalid-input', 'Default directory is invalid.')

  const isNew = !input.id
  if (!isNew && !existing.some((server) => server.id === input.id))
    return fail('not-found', 'Server no longer exists.')
  const id = isNew ? createId() : input.id

  if (jumpServerId !== null) {
    if (!existing.some((server) => server.id === jumpServerId))
      return fail('invalid-input', 'Jump host no longer exists.')
    const candidate: SshServerConfig = {
      id, name, host, port, username, privateKeyPath, agentSocketPath, defaultDirectory, jumpServerId,
      authMethod: input.authMethod
    }
    const others = existing.filter((server) => server.id !== id)
    const chain = resolveJumpChain([...others, candidate], id)
    if (!chain.ok) return chain
  }

  return ok({
    id,
    name,
    host,
    port,
    username,
    authMethod: input.authMethod,
    privateKeyPath,
    agentSocketPath,
    defaultDirectory,
    jumpServerId
  })
}

/** Returns the hops needed to reach a server, outermost jump host first and the target last. */
export const resolveJumpChain = (
  servers: readonly SshServerConfig[],
  targetId: string
): SshResult<SshServerConfig[]> => {
  const byId = new Map(servers.map((server) => [server.id, server]))
  const chain: SshServerConfig[] = []
  const visited = new Set<string>()
  let currentId: string | null = targetId
  while (currentId !== null) {
    if (visited.has(currentId))
      return fail('invalid-input', 'Jump hosts form a loop; a server cannot reach itself.')
    const server = byId.get(currentId)
    if (!server) return fail('not-found', 'A server in the jump host chain no longer exists.')
    visited.add(currentId)
    chain.unshift(server)
    currentId = server.jumpServerId
  }
  return ok(chain)
}

export const validateBookmarkInput = (
  input: SshBookmarkInput,
  servers: readonly SshServerConfig[],
  existing: readonly SshBookmark[],
  createId: () => string
): SshResult<SshBookmark> => {
  if (!input || typeof input !== 'object') return fail('invalid-input', 'Invalid bookmark.')
  const label = text(input.label)
  if (!label || label.length > MAX_NAME_LENGTH) return fail('invalid-input', 'Bookmark name is required.')
  if (!servers.some((server) => server.id === input.serverId))
    return fail('not-found', 'The bookmark server no longer exists.')
  const remotePath = normalizeRemotePath(text(input.path))
  if (!remotePath) return fail('invalid-input', 'Bookmark path must be an absolute remote path.')
  const isNew = !input.id
  if (!isNew && !existing.some((bookmark) => bookmark.id === input.id))
    return fail('not-found', 'Bookmark no longer exists.')
  return ok({ id: isNew ? createId() : input.id, label, serverId: input.serverId, path: remotePath })
}

/** The OpenSSH known_hosts spelling, so one host on different ports keeps separate keys. */
export const knownHostKey = (host: string, port: number): string =>
  port === DEFAULT_SSH_PORT ? host.toLowerCase() : `[${host.toLowerCase()}]:${port}`

/** Keeps only string secrets for known server ids from an untrusted renderer payload. */
export const sanitizeOneTimeSecrets = (value: unknown): SshOneTimeSecrets => {
  if (!value || typeof value !== 'object') return {}
  const entries = Object.entries(value as Record<string, unknown>)
    .filter(([serverId, secrets]) => isValidId(serverId) && !!secrets && typeof secrets === 'object')
    .map(([serverId, secrets]) => {
      const { password, passphrase } = secrets as Record<string, unknown>
      return [
        serverId,
        {
          ...(typeof password === 'string' ? { password } : {}),
          ...(typeof passphrase === 'string' ? { passphrase } : {})
        }
      ] as const
    })
  return Object.fromEntries(entries)
}
