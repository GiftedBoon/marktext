import type { SshAuthMethod, SshServerInput, SshServerView } from '@shared/types/ssh'

const DEFAULT_SSH_PORT = 22

/** Editable form state for one server; secrets start empty because stored values never reach the renderer. */
export interface ServerDraft {
  id: string
  name: string
  host: string
  port: number
  username: string
  authMethod: SshAuthMethod
  privateKeyPath: string
  agentSocketPath: string
  defaultDirectory: string
  jumpServerId: string | null
  password: string
  passphrase: string
  hasPassword: boolean
  hasPassphrase: boolean
  forgetPassword: boolean
  forgetPassphrase: boolean
}

export const createServerDraft = (server: SshServerView | null): ServerDraft => ({
  id: server?.id ?? '',
  name: server?.name ?? '',
  host: server?.host ?? '',
  port: server?.port ?? DEFAULT_SSH_PORT,
  username: server?.username ?? '',
  authMethod: server?.authMethod ?? 'password',
  privateKeyPath: server?.privateKeyPath ?? '',
  agentSocketPath: server?.agentSocketPath ?? '',
  defaultDirectory: server?.defaultDirectory ?? '',
  jumpServerId: server?.jumpServerId ?? null,
  password: '',
  passphrase: '',
  hasPassword: server?.hasPassword ?? false,
  hasPassphrase: server?.hasPassphrase ?? false,
  forgetPassword: false,
  forgetPassphrase: false
})

/** Empty secret fields keep what is stored; "forget" clears it; anything typed replaces it. */
const secretUpdate = (typed: string, forget: boolean): string | undefined => {
  if (forget) return ''
  return typed ? typed : undefined
}

export const draftToInput = (draft: ServerDraft): SshServerInput => ({
  id: draft.id,
  name: draft.name.trim(),
  host: draft.host.trim(),
  port: draft.port,
  username: draft.username.trim(),
  authMethod: draft.authMethod,
  privateKeyPath: draft.privateKeyPath.trim(),
  agentSocketPath: draft.agentSocketPath.trim(),
  defaultDirectory: draft.defaultDirectory.trim(),
  jumpServerId: draft.jumpServerId || null,
  secrets: {
    password: secretUpdate(draft.password, draft.forgetPassword),
    passphrase: secretUpdate(draft.passphrase, draft.forgetPassphrase)
  }
})
