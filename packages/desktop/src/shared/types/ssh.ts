/** Cross-process types for SSH remote servers, remote directory browsing and bookmarks. */

export type SshAuthMethod = 'password' | 'privateKey' | 'agent'

/** Persisted server settings; secrets live in the OS keychain, never in this record. */
export interface SshServerConfig {
  id: string
  name: string
  host: string
  port: number
  username: string
  authMethod: SshAuthMethod
  // Local path of the private key; only used when authMethod is 'privateKey'.
  privateKeyPath: string
  // SSH agent socket (IdentityAgent); empty uses SSH_AUTH_SOCK or the platform default.
  agentSocketPath: string
  // Absolute remote path, or a path starting with `~` resolved against the login directory.
  defaultDirectory: string
  // Another configured server used as the SSH jump host (ProxyJump); null connects directly.
  jumpServerId: string | null
}

/** Server settings as shown to the renderer, with secret presence but not secret values. */
export interface SshServerView extends SshServerConfig {
  hasPassword: boolean
  hasPassphrase: boolean
}

/**
 * Secret updates sent with a server edit: undefined keeps the stored secret,
 * an empty string removes it, and any other value replaces it.
 */
export interface SshServerSecretsInput {
  password?: string
  passphrase?: string
}

/** Server edit payload; an empty id creates a new server. */
export interface SshServerInput extends SshServerConfig {
  secrets?: SshServerSecretsInput
}

/** A named shortcut to a directory on one configured server. */
export interface SshBookmark {
  id: string
  label: string
  serverId: string
  path: string
}

/** Bookmark edit payload; an empty id creates a new bookmark. */
export type SshBookmarkInput = SshBookmark

export interface SshConfigSnapshot {
  servers: SshServerView[]
  bookmarks: SshBookmark[]
}

export interface SshRemoteEntry {
  name: string
  // Absolute POSIX path on the remote server.
  path: string
  isDirectory: boolean
  isSymbolicLink: boolean
  size: number
  mtimeMs: number
}

export type SshConnectionStatus = 'connected' | 'disconnected'

export interface SshConnectResult {
  homeDirectory: string
  // Resolved default directory, or the login directory when none is configured.
  initialDirectory: string
}

/**
 * Secrets typed at connect time for servers without stored credentials,
 * keyed by server id so each hop of a jump chain can be answered.
 */
export type SshOneTimeSecrets = Record<string, SshServerSecretsInput>

/** A concrete `Host` alias from ~/.ssh/config, resolved the way OpenSSH would connect to it. */
export interface SshConfigHost {
  alias: string
  host: string
  port: number
  username: string
  authMethod: SshAuthMethod
  privateKeyPath: string
  agentSocketPath: string
  // Jump host aliases or `user@host:port` specs, outermost first.
  jumpChain: string[]
  // Set when MarkText cannot reproduce how OpenSSH reaches this host.
  unsupportedReason: string | null
  // A configured server that already connects the same way.
  existingServerId: string | null
}

export interface SshConfigImportResult {
  snapshot: SshConfigSnapshot
  serverId: string
  // Names of servers this import created, including jump hosts.
  createdNames: string[]
}

export type SshErrorCode =
  | 'invalid-input'
  | 'not-found'
  | 'not-connected'
  | 'missing-secret'
  | 'host-key-rejected'
  | 'too-large'
  | 'local-changes'
  | 'failed'

export interface SshError {
  code: SshErrorCode
  message: string
  // Server whose credentials are missing, set with 'missing-secret'.
  serverId?: string
  // Which secret is missing, set with 'missing-secret'.
  secret?: keyof SshServerSecretsInput
}

export type SshResult<T> = { ok: true; value: T } | { ok: false; error: SshError }
