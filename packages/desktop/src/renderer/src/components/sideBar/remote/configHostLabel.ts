import type { SshConfigHost } from '@shared/types/ssh'

type Translate = (key: string, params?: Record<string, unknown>) => string

const DEFAULT_SSH_PORT = 22

/** `user@host[:port]`, plus the jump chain (outermost first) when there is one. */
export const describeConfigHost = (t: Translate, host: SshConfigHost): string => {
  const port = host.port === DEFAULT_SSH_PORT ? '' : `:${host.port}`
  const address = `${host.username}@${host.host}${port}`
  if (!host.jumpChain.length) return address
  return `${address} · ${t('sideBar.remote.form.via', { name: host.jumpChain.join(' → ') })}`
}
