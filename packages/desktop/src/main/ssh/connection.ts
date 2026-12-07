import { createHash } from 'node:crypto'
import type { Duplex } from 'node:stream'
import log from 'electron-log'
import { Client, type ConnectConfig, type HostVerifier, type SFTPWrapper } from 'ssh2'
import type { SshServerConfig } from '@shared/types/ssh'

// Time the server gets to finish the handshake, not counting the host-key prompt.
const HANDSHAKE_TIMEOUT_MS = 20_000
const KEEPALIVE_INTERVAL_MS = 15_000
const KEEPALIVE_COUNT_MAX = 4
const PASSWORD_PROMPT = /password/i

/** Authentication material for one hop; exactly the fields its auth method needs. */
export interface SshHopAuth {
  password?: string
  privateKey?: Buffer
  passphrase?: string
  agent?: string
}

/** Resolves to true when the user (or the known-hosts store) trusts this host key. */
export type HostKeyVerifier = (server: SshServerConfig, fingerprint: string) => Promise<boolean>

/** Raised when one hop of a jump chain fails, so callers can tell which server to fix. */
export class SshHopError extends Error {
  constructor(
    readonly server: SshServerConfig,
    readonly reason: 'host-key-rejected' | 'authentication' | 'network',
    message: string
  ) {
    super(message)
    this.name = 'SshHopError'
  }
}

/** OpenSSH `ssh-keygen -l` style fingerprint of a raw public host key. */
export const hostKeyFingerprint = (key: Buffer): string =>
  `SHA256:${createHash('sha256').update(key).digest('base64').replace(/=+$/, '')}`

/** A timeout that can be paused while waiting on the user. */
const pausableTimer = (durationMs: number, onExpire: () => void) => {
  let timer: NodeJS.Timeout | undefined
  const start = (): void => {
    timer = setTimeout(onExpire, durationMs)
  }
  const stop = (): void => clearTimeout(timer)
  start()
  return { pause: stop, resume: start, stop }
}

const connectHop = (
  server: SshServerConfig,
  auth: SshHopAuth,
  verifyHostKey: HostKeyVerifier,
  sock?: Duplex
): Promise<Client> =>
  new Promise((resolve, reject) => {
    const client = new Client()
    let isSettled = false
    let hostKeyRejected = false

    const settle = (error: SshHopError | null): void => {
      if (isSettled) return
      isSettled = true
      timer.stop()
      if (!error) {
        resolve(client)
        return
      }
      client.end()
      reject(error)
    }
    const timer = pausableTimer(HANDSHAKE_TIMEOUT_MS, () => {
      settle(new SshHopError(server, 'network', 'Timed out while waiting for the SSH handshake.'))
    })

    const hostVerifier = (key: Buffer, verify: (valid: boolean) => void): void => {
      timer.pause()
      verifyHostKey(server, hostKeyFingerprint(key))
        .catch(() => false)
        .then((accepted) => {
          hostKeyRejected = !accepted
          timer.resume()
          verify(accepted)
        })
    }
    client.once('ready', () => settle(null))
    client.on('error', (error: Error & { level?: string }) => {
      // An unreachable agent only skips that method; ssh2 goes on with the next one.
      if (error.level === 'agent') return
      if (hostKeyRejected)
        settle(new SshHopError(server, 'host-key-rejected', 'The server host key was not trusted.'))
      else if (error.level === 'client-authentication')
        settle(new SshHopError(server, 'authentication', error.message))
      else settle(new SshHopError(server, 'network', error.message))
    })
    // A server or jump host can drop the connection mid-handshake without an error event.
    client.once('close', () => {
      settle(new SshHopError(server, 'network', `Connection to ${server.host}:${server.port} was closed.`))
    })
    // Servers that only offer keyboard-interactive still expect the account password;
    // other prompts (such as one-time codes) are not supported and get an empty answer.
    client.on('keyboard-interactive', (_name, _instructions, _lang, prompts, finish) => {
      finish(prompts.map((prompt) => (PASSWORD_PROMPT.test(prompt.prompt) ? (auth.password ?? '') : '')))
    })
    const config: ConnectConfig = {
      host: server.host,
      port: server.port,
      username: server.username,
      sock,
      // Disabled in favor of the pausable timer above.
      readyTimeout: 0,
      keepaliveInterval: KEEPALIVE_INTERVAL_MS,
      keepaliveCountMax: KEEPALIVE_COUNT_MAX,
      tryKeyboard: server.authMethod === 'password',
      hostVerifier: hostVerifier as HostVerifier,
      password: auth.password,
      privateKey: auth.privateKey,
      passphrase: auth.passphrase,
      agent: auth.agent
    }
    client.connect(config)
  })

const forwardTo = (via: Client, server: SshServerConfig): Promise<Duplex> =>
  new Promise((resolve, reject) => {
    via.forwardOut('127.0.0.1', 0, server.host, server.port, (error, channel) => {
      if (error)
        reject(new SshHopError(server, 'network', `Jump host could not reach ${server.host}:${server.port}: ${error.message}`))
      else resolve(channel)
    })
  })

/** Rejects if the client closes before the operation completes. */
const untilClosed = <T>(client: Client, operation: (done: (error: Error | undefined, value?: T) => void) => void): Promise<T> =>
  new Promise((resolve, reject) => {
    const onClose = (): void => reject(new Error('The SSH connection was closed.'))
    client.once('close', onClose)
    operation((error, value) => {
      client.removeListener('close', onClose)
      if (error) reject(error)
      else resolve(value as T)
    })
  })

/** An authenticated SFTP channel to one server, possibly tunneled through jump hosts. */
export class SshSession {
  private _closed = false
  private readonly _closeListeners = new Set<() => void>()

  constructor(
    readonly serverId: string,
    readonly sftp: SFTPWrapper,
    readonly homeDirectory: string,
    // Outermost jump host first, target last.
    private readonly _clients: Client[]
  ) {
    for (const client of _clients) {
      client.removeAllListeners('error')
      // Errors after the handshake (keepalive timeouts, resets) end the session instead of crashing main.
      client.on('error', (error) => {
        log.warn(`SSH connection to server ${serverId} failed`, error)
        this.close()
      })
      client.once('close', () => this.close())
    }
    sftp.once('close', () => this.close())
  }

  get isClosed(): boolean {
    return this._closed
  }

  onClose(listener: () => void): void {
    this._closeListeners.add(listener)
  }

  close(): void {
    if (this._closed) return
    this._closed = true
    // Tear down from the target outward so tunnels close after the traffic they carry.
    for (const client of [...this._clients].reverse()) client.end()
    for (const listener of this._closeListeners) listener()
    this._closeListeners.clear()
  }
}

/**
 * Connects through every hop of a jump chain (outermost first) and opens SFTP on the last.
 * Already-connected hops are closed when a later hop fails.
 */
export const openSession = async(
  chain: readonly SshServerConfig[],
  authFor: (server: SshServerConfig) => SshHopAuth,
  verifyHostKey: HostKeyVerifier
): Promise<SshSession> => {
  const clients: Client[] = []
  try {
    for (const server of chain) {
      const previous = clients.at(-1)
      const sock = previous ? await forwardTo(previous, server) : undefined
      clients.push(await connectHop(server, authFor(server), verifyHostKey, sock))
    }
    const target = clients.at(-1)
    const server = chain.at(-1)
    if (!target || !server) throw new Error('No server to connect to.')
    const sftp = await untilClosed<SFTPWrapper>(target, (done) => target.sftp(done))
    const homeDirectory = await untilClosed<string>(target, (done) => sftp.realpath('.', done))
    return new SshSession(server.id, sftp, homeDirectory, clients)
  } catch (error) {
    for (const client of [...clients].reverse()) client.end()
    throw error
  }
}
