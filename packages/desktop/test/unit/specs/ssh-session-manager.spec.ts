import { afterEach, describe, expect, it, vi, beforeEach } from 'vitest'
import type * as FsPromises from 'node:fs/promises'
import type { SshServerConfig } from '@shared/types/ssh'
import type * as Connection from '../../../src/main/ssh/connection'

const openSession = vi.fn()
const parseKey = vi.fn()

vi.mock('ssh2', () => ({ utils: { parseKey: (...args: unknown[]) => parseKey(...args) } }))
vi.mock('node:fs/promises', async(importOriginal) => ({
  ...(await importOriginal<typeof FsPromises>()),
  readFile: vi.fn(async() => Buffer.from('KEY'))
}))
vi.mock('../../../src/main/ssh/messages', () => ({
  tr: (key: string) => key,
  errorMessage: (error: unknown) => (error instanceof Error ? error.message : String(error))
}))
vi.mock('../../../src/main/ssh/connection', async(importOriginal) => ({
  ...(await importOriginal<typeof Connection>()),
  openSession: (...args: unknown[]) => openSession(...args)
}))

const { SshSessionManager, agentSocket } = await import('../../../src/main/ssh/sessionManager')
const { SshHopError } = await import('../../../src/main/ssh/connection')

const server = (overrides: Partial<SshServerConfig>): SshServerConfig => ({
  id: 'target',
  name: 'Target',
  host: 'target.internal',
  port: 22,
  username: 'alice',
  authMethod: 'password',
  privateKeyPath: '',
  agentSocketPath: '',
  defaultDirectory: '',
  jumpServerId: null,
  ...overrides
})

const fakeSession = () => {
  const listeners: Array<() => void> = []
  return {
    serverId: 'target',
    homeDirectory: '/home/alice',
    isClosed: false,
    onClose: (listener: () => void) => listeners.push(listener),
    close: () => listeners.forEach((listener) => listener())
  }
}

const createManager = (servers: SshServerConfig[], secrets: Record<string, string> = {}) => {
  const knownHosts: Record<string, string> = {}
  const store = {
    data: async() => ({ servers }),
    getSecret: async(serverId: string, kind: string) => secrets[`${serverId}:${kind}`] ?? null,
    getKnownHost: async(key: string) => knownHosts[key],
    setKnownHost: async(key: string, fingerprint: string) => {
      knownHosts[key] = fingerprint
    }
  }
  const prompter = { confirmNewHost: vi.fn(async() => true), confirmChangedHost: vi.fn(async() => false) }
  const onStatus = vi.fn()
  const manager = new SshSessionManager(store as never, prompter, onStatus)
  return { manager, prompter, onStatus, knownHosts }
}

beforeEach(() => {
  openSession.mockReset()
  parseKey.mockReset()
  vi.stubEnv('SSH_AUTH_SOCK', '')
})

afterEach(() => {
  vi.unstubAllEnvs()
})

describe('SshSessionManager', () => {
  it('asks for a password that is neither stored nor typed, naming the hop that needs it', async() => {
    const servers = [server({ jumpServerId: 'bastion' }), server({ id: 'bastion', name: 'Bastion', authMethod: 'agent' })]
    const { manager } = createManager(servers)
    vi.stubEnv('SSH_AUTH_SOCK', '/tmp/agent.sock')

    const result = await manager.connect('target')

    expect(result).toMatchObject({ ok: false, error: { code: 'missing-secret', serverId: 'target', secret: 'password' } })
    expect(openSession).not.toHaveBeenCalled()
  })

  it('connects through the jump chain with one-time secrets and reports the status', async() => {
    const servers = [server({ jumpServerId: 'bastion' }), server({ id: 'bastion', name: 'Bastion' })]
    const { manager, onStatus } = createManager(servers, { 'bastion:password': 'stored' })
    const session = fakeSession()
    openSession.mockResolvedValueOnce(session)

    const result = await manager.connect('target', { target: { password: 'typed' } })

    expect(result).toEqual({ ok: true, value: session })
    const [chain, authFor] = openSession.mock.calls[0]
    expect(chain.map((hop: SshServerConfig) => hop.id)).toEqual(['bastion', 'target'])
    expect(authFor(servers[1])).toEqual({ password: 'stored' })
    expect(authFor(servers[0])).toEqual({ password: 'typed' })
    expect(onStatus).toHaveBeenCalledWith('target', 'connected')
    expect(manager.connectedServerIds()).toEqual(['target'])

    session.close()
    expect(onStatus).toHaveBeenLastCalledWith('target', 'disconnected')
    expect(manager.connectedServerIds()).toEqual([])
  })

  it('asks again for the password after the server rejects it', async() => {
    const { manager } = createManager([server({})], { 'target:password': 'wrong' })
    openSession.mockRejectedValueOnce(new SshHopError(server({}), 'authentication', 'All methods failed'))

    expect(await manager.connect('target')).toMatchObject({
      ok: false,
      error: { code: 'missing-secret', serverId: 'target', secret: 'password' }
    })
  })

  it('asks for the passphrase of an encrypted private key', async() => {
    const { manager } = createManager([server({ authMethod: 'privateKey', privateKeyPath: '~/.ssh/id_ed25519' })])
    parseKey.mockReturnValueOnce(new Error('Encrypted private OpenSSH key detected, but no passphrase given'))

    expect(await manager.connect('target')).toMatchObject({
      ok: false,
      error: { code: 'missing-secret', secret: 'passphrase' }
    })
  })

  it('trusts a new host key once confirmed and refuses a changed key the user rejects', async() => {
    const { manager, prompter, knownHosts } = createManager([server({})], { 'target:password': 'pw' })
    openSession.mockImplementation(async(_chain, _auth, verify) => {
      const accepted = await verify(server({}), 'SHA256:first')
      if (!accepted) throw new SshHopError(server({}), 'host-key-rejected', 'rejected')
      return fakeSession()
    })

    expect((await manager.connect('target')).ok).toBe(true)
    expect(prompter.confirmNewHost).toHaveBeenCalledTimes(1)
    expect(knownHosts['target.internal']).toBe('SHA256:first')

    manager.disconnectAll()
    knownHosts['target.internal'] = 'SHA256:previous'
    expect(await manager.connect('target')).toMatchObject({ ok: false, error: { code: 'host-key-rejected' } })
    expect(prompter.confirmChangedHost).toHaveBeenCalledWith(null, expect.anything(), 'SHA256:first', 'SHA256:previous')
    expect(knownHosts['target.internal']).toBe('SHA256:previous')
  })

  it('shares one connection attempt between concurrent requests', async() => {
    const { manager } = createManager([server({})], { 'target:password': 'pw' })
    openSession.mockResolvedValue(fakeSession())

    const [first, second] = await Promise.all([manager.connect('target'), manager.connect('target')])

    expect(openSession).toHaveBeenCalledTimes(1)
    expect(first).toEqual(second)
  })
})

describe('ssh agent selection', () => {
  it('prefers SSH_AUTH_SOCK and falls back to the Windows OpenSSH agent pipe', () => {
    expect(agentSocket('darwin', { SSH_AUTH_SOCK: '/tmp/agent.sock' })).toBe('/tmp/agent.sock')
    expect(agentSocket('linux', {})).toBeUndefined()
    expect(agentSocket('win32', {})).toBe('\\\\.\\pipe\\openssh-ssh-agent')
    expect(agentSocket('win32', { SSH_AUTH_SOCK: 'pageant' })).toBe('pageant')
  })
})

describe('SshSessionManager cancellation', () => {
  it('discards a connection that finished after the server was disconnected', async() => {
    const { manager, onStatus } = createManager([server({})], { 'target:password': 'pw' })
    const session = fakeSession()
    let finish!: (value: unknown) => void
    openSession.mockReturnValueOnce(new Promise((resolve) => { finish = resolve }))

    const attempt = manager.connect('target')
    await vi.waitFor(() => expect(openSession).toHaveBeenCalled())
    manager.disconnect('target')
    finish(session)

    expect(await attempt).toMatchObject({ ok: false, error: { code: 'failed' } })
    expect(manager.connectedServerIds()).toEqual([])
    expect(onStatus).not.toHaveBeenCalledWith('target', 'connected')
  })
})

describe('SshSessionManager agent use', () => {
  const keyServer = server({ authMethod: 'privateKey', privateKeyPath: '~/.ssh/id_ed25519', agentSocketPath: '/tmp/1password.sock' })

  it('tries the agent for an encrypted key before asking for its passphrase', async() => {
    const { manager } = createManager([keyServer])
    parseKey.mockReturnValue(new Error('Encrypted private OpenSSH key detected, but no passphrase given'))
    openSession.mockResolvedValueOnce(fakeSession())

    expect((await manager.connect('target')).ok).toBe(true)
    const [, authFor] = openSession.mock.calls[0]
    expect(authFor(keyServer)).toEqual({ agent: '/tmp/1password.sock' })
  })

  it('asks for the passphrase when the agent cannot authenticate the encrypted key', async() => {
    const { manager } = createManager([keyServer])
    parseKey.mockReturnValue(new Error('Encrypted private OpenSSH key detected, but no passphrase given'))
    openSession.mockRejectedValueOnce(new SshHopError(keyServer, 'authentication', 'All methods failed'))

    expect(await manager.connect('target')).toMatchObject({
      ok: false,
      error: { code: 'missing-secret', serverId: 'target', secret: 'passphrase' }
    })
  })

  it('offers the agent after an unencrypted key, as OpenSSH does', async() => {
    const { manager } = createManager([keyServer])
    parseKey.mockReturnValue({})
    openSession.mockResolvedValueOnce(fakeSession())

    await manager.connect('target')
    const [, authFor] = openSession.mock.calls[0]
    expect(authFor(keyServer)).toEqual({ privateKey: Buffer.from('KEY'), passphrase: undefined, agent: '/tmp/1password.sock' })
  })
})
