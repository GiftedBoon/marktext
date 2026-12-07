import { mkdtemp, readFile, rm } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { SshServerInput } from '@shared/types/ssh'

vi.mock('keytar', () => ({ default: {} }))
vi.mock('../../../src/main/ssh/messages', () => ({
  tr: (key: string) => key,
  errorMessage: (error: unknown) => (error instanceof Error ? error.message : String(error))
}))

const { SshConfigStore, parseStoreData } = await import('../../../src/main/ssh/configStore')

class MemoryVault {
  readonly secrets = new Map<string, string>()
  get = async(account: string) => this.secrets.get(account) ?? null
  set = async(account: string, value: string) => {
    this.secrets.set(account, value)
  }
  remove = async(account: string) => {
    this.secrets.delete(account)
  }
}

const serverInput = (overrides: Partial<SshServerInput> = {}): SshServerInput => ({
  id: '',
  name: 'Docs',
  host: 'docs.example.com',
  port: 22,
  username: 'alice',
  authMethod: 'password',
  privateKeyPath: '',
  agentSocketPath: '',
  defaultDirectory: '~/notes',
  jumpServerId: null,
  ...overrides
})

let tempDir: string

beforeEach(async() => {
  tempDir = await mkdtemp(path.join(os.tmpdir(), 'mt-ssh-'))
})

afterEach(async() => {
  await rm(tempDir, { recursive: true, force: true })
})

describe('SshConfigStore', () => {
  const createStore = (vault = new MemoryVault()) => {
    let next = 0
    return new SshConfigStore(path.join(tempDir, 'ssh-remotes.json'), vault, () => `id-${++next}`)
  }

  it('persists servers without secrets and keeps secrets in the vault', async() => {
    const vault = new MemoryVault()
    const store = createStore(vault)
    const saved = await store.saveServer(serverInput({ secrets: { password: 'hunter2' } }))
    expect(saved).toMatchObject({ ok: true, value: { id: 'id-1', defaultDirectory: '~/notes' } })

    const file = await readFile(path.join(tempDir, 'ssh-remotes.json'), 'utf8')
    expect(file).not.toContain('hunter2')
    expect(vault.secrets.get('id-1:password')).toBe('hunter2')
    expect((await store.snapshot()).servers[0]).toMatchObject({ hasPassword: true, hasPassphrase: false })

    const reloaded = createStore(vault)
    expect((await reloaded.snapshot()).servers.map((server) => server.name)).toEqual(['Docs'])
  })

  it('keeps a stored secret when the edit leaves it undefined and removes it when empty', async() => {
    const vault = new MemoryVault()
    const store = createStore(vault)
    await store.saveServer(serverInput({ secrets: { password: 'one' } }))
    await store.saveServer(serverInput({ id: 'id-1', name: 'Renamed', secrets: {} }))
    expect(vault.secrets.get('id-1:password')).toBe('one')
    await store.saveServer(serverInput({ id: 'id-1', secrets: { password: '' } }))
    expect(vault.secrets.has('id-1:password')).toBe(false)
  })

  it('refuses to delete a jump host that another server still uses', async() => {
    const store = createStore()
    await store.saveServer(serverInput({ name: 'Bastion' }))
    await store.saveServer(serverInput({ name: 'Internal', jumpServerId: 'id-1' }))
    expect(await store.deleteServer('id-1')).toMatchObject({ ok: false, error: { code: 'invalid-input' } })
  })

  it('deletes a server together with its bookmarks and secrets', async() => {
    const vault = new MemoryVault()
    const store = createStore(vault)
    await store.saveServer(serverInput({ secrets: { password: 'pw' } }))
    await store.saveBookmark({ id: '', label: 'Notes', serverId: 'id-1', path: '/home/alice/notes' })
    expect((await store.snapshot()).bookmarks).toHaveLength(1)

    expect(await store.deleteServer('id-1')).toEqual({ ok: true, value: undefined })
    expect(await store.snapshot()).toEqual({ servers: [], bookmarks: [] })
    expect(vault.secrets.size).toBe(0)
  })

  it('remembers accepted host key fingerprints', async() => {
    const store = createStore()
    await store.setKnownHost('docs.example.com', 'SHA256:abc')
    expect(await createStore().getKnownHost('docs.example.com')).toBe('SHA256:abc')
  })

  it('drops invalid entries from a hand-edited file and detaches missing jump hosts', () => {
    const data = parseStoreData({
      version: 1,
      servers: [
        { ...serverInput(), id: 'ok', jumpServerId: 'missing' },
        { ...serverInput(), id: 'bad', port: 'nope' },
        { name: 'no id' }
      ],
      bookmarks: [
        { id: 'b1', label: 'Notes', serverId: 'ok', path: '/srv/notes' },
        { id: 'b2', label: 'Orphan', serverId: 'gone', path: '/srv' },
        { id: 'b3', label: 'Relative', serverId: 'ok', path: 'srv' }
      ],
      knownHosts: { 'docs.example.com': 'SHA256:abc', broken: 42 }
    })
    expect(data.servers.map((server) => [server.id, server.jumpServerId])).toEqual([['ok', null]])
    expect(data.bookmarks.map((bookmark) => bookmark.id)).toEqual(['b1'])
    expect(data.knownHosts).toEqual({ 'docs.example.com': 'SHA256:abc' })
  })

  it('rejects files written by an unknown version', () => {
    expect(() => parseStoreData({ version: 2 })).toThrow()
  })
})
