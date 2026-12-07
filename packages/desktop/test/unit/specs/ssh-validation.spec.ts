import { describe, expect, it } from 'vitest'
import type { SshServerConfig, SshServerInput } from '@shared/types/ssh'
import {
  knownHostKey,
  normalizeRemotePath,
  resolveJumpChain,
  resolveRemotePath,
  sanitizeOneTimeSecrets,
  validateBookmarkInput,
  validateServerInput
} from '../../../src/main/ssh/validation'
import { mirrorKeyFor, mirrorPathFor, parseMirrorSlot, safeLocalName } from '../../../src/main/ssh/mirror'
import path from 'node:path'

const server = (overrides: Partial<SshServerConfig> = {}): SshServerConfig => ({
  id: 'srv-1',
  name: 'Docs',
  host: 'docs.example.com',
  port: 22,
  username: 'alice',
  authMethod: 'password',
  privateKeyPath: '',
  agentSocketPath: '',
  defaultDirectory: '',
  jumpServerId: null,
  ...overrides
})

const input = (overrides: Partial<SshServerInput> = {}): SshServerInput => ({ ...server({ id: '' }), ...overrides })

describe('ssh remote paths', () => {
  it('normalizes absolute paths and drops trailing slashes', () => {
    expect(normalizeRemotePath('/srv//docs/./notes/')).toBe('/srv/docs/notes')
    expect(normalizeRemotePath('/srv/docs/../etc')).toBe('/srv/etc')
    expect(normalizeRemotePath('/')).toBe('/')
  })

  it('rejects relative paths and control characters', () => {
    expect(normalizeRemotePath('srv/docs')).toBeNull()
    expect(normalizeRemotePath('/srv/\u0000docs')).toBeNull()
  })

  it('resolves home-relative default directories against the login directory', () => {
    expect(resolveRemotePath('', '/home/alice')).toBe('/home/alice')
    expect(resolveRemotePath('~', '/home/alice')).toBe('/home/alice')
    expect(resolveRemotePath('~/notes', '/home/alice')).toBe('/home/alice/notes')
    expect(resolveRemotePath('notes/2026', '/home/alice')).toBe('/home/alice/notes/2026')
    expect(resolveRemotePath('/srv/docs', '/home/alice')).toBe('/srv/docs')
  })
})

describe('ssh server validation', () => {
  it('creates a trimmed server with a generated id and default port', () => {
    const result = validateServerInput(
      input({ name: ' Docs ', host: ' docs.example.com ', port: undefined as unknown as number }),
      [],
      () => 'new-id'
    )
    expect(result).toEqual({ ok: true, value: server({ id: 'new-id' }) })
  })

  it.each([
    ['empty name', { name: ' ' }],
    ['host with spaces', { host: 'docs example.com' }],
    ['host with URL syntax', { host: 'ssh://docs.example.com' }],
    ['port out of range', { port: 70000 }],
    ['username with @', { username: 'alice@docs' }],
    ['unknown auth method', { authMethod: 'kerberos' as never }],
    ['private key without a path', { authMethod: 'privateKey' as const, privateKeyPath: '' }]
  ])('rejects %s', (_label, overrides) => {
    const result = validateServerInput(input(overrides), [], () => 'new-id')
    expect(result.ok).toBe(false)
  })

  it('rejects edits of servers that no longer exist', () => {
    const result = validateServerInput(input({ id: 'gone' }), [], () => 'new-id')
    expect(result).toMatchObject({ ok: false, error: { code: 'not-found' } })
  })

  it('rejects a jump host that would route a server through itself', () => {
    const bastion = server({ id: 'bastion', jumpServerId: 'target' })
    const target = server({ id: 'target' })
    const result = validateServerInput({ ...target, jumpServerId: 'bastion' }, [bastion, target], () => 'x')
    expect(result).toMatchObject({ ok: false, error: { code: 'invalid-input' } })
  })

  it('accepts an existing jump host', () => {
    const bastion = server({ id: 'bastion' })
    const result = validateServerInput(input({ jumpServerId: 'bastion' }), [bastion], () => 'target')
    expect(result).toMatchObject({ ok: true, value: { id: 'target', jumpServerId: 'bastion' } })
  })
})

describe('ssh jump chains', () => {
  it('orders hops from the outermost jump host to the target', () => {
    const servers = [
      server({ id: 'target', jumpServerId: 'inner' }),
      server({ id: 'inner', jumpServerId: 'outer' }),
      server({ id: 'outer' })
    ]
    const result = resolveJumpChain(servers, 'target')
    expect(result.ok && result.value.map((hop) => hop.id)).toEqual(['outer', 'inner', 'target'])
  })

  it('reports loops and missing hops instead of recursing forever', () => {
    const loop = [server({ id: 'a', jumpServerId: 'b' }), server({ id: 'b', jumpServerId: 'a' })]
    expect(resolveJumpChain(loop, 'a')).toMatchObject({ ok: false, error: { code: 'invalid-input' } })
    expect(resolveJumpChain([server({ id: 'a', jumpServerId: 'gone' })], 'a')).toMatchObject({
      ok: false,
      error: { code: 'not-found' }
    })
  })
})

describe('ssh bookmarks', () => {
  it('normalizes the bookmarked path and keeps the id when editing', () => {
    const existing = [{ id: 'b1', label: 'Old', serverId: 'srv-1', path: '/srv' }]
    const result = validateBookmarkInput(
      { id: 'b1', label: ' Notes ', serverId: 'srv-1', path: '/srv/notes/' },
      [server()],
      existing,
      () => 'unused'
    )
    expect(result).toEqual({ ok: true, value: { id: 'b1', label: 'Notes', serverId: 'srv-1', path: '/srv/notes' } })
  })

  it('rejects relative paths, empty labels and unknown servers', () => {
    const create = (overrides: object) =>
      validateBookmarkInput(
        { id: '', label: 'Notes', serverId: 'srv-1', path: '/srv', ...overrides },
        [server()],
        [],
        () => 'b2'
      )
    expect(create({ path: 'srv' }).ok).toBe(false)
    expect(create({ label: '' }).ok).toBe(false)
    expect(create({ serverId: 'other' })).toMatchObject({ ok: false, error: { code: 'not-found' } })
  })
})

describe('ssh known hosts and secrets', () => {
  it('uses the OpenSSH known_hosts spelling for non-default ports', () => {
    expect(knownHostKey('Docs.Example.com', 22)).toBe('docs.example.com')
    expect(knownHostKey('docs.example.com', 2222)).toBe('[docs.example.com]:2222')
  })

  it('keeps only string secrets for valid server ids', () => {
    expect(
      sanitizeOneTimeSecrets({
        'srv-1': { password: 'pw', passphrase: 42 },
        '../evil': { password: 'x' },
        'srv-2': null
      })
    ).toEqual({ 'srv-1': { password: 'pw' } })
    expect(sanitizeOneTimeSecrets('nope')).toEqual({})
  })
})

describe('ssh mirror paths', () => {
  const root = path.resolve('/tmp/mt-ssh-mirror')

  it('stores each remote file in its own hashed slot under a readable name', () => {
    const local = mirrorPathFor(root, 'srv-1', '/srv/docs/todo.md')
    expect(local).toBe(path.join(root, 'srv-1', mirrorKeyFor('srv-1', '/srv/docs/todo.md'), 'todo.md'))
    expect(parseMirrorSlot(root, local as string)).toEqual({
      serverId: 'srv-1',
      key: mirrorKeyFor('srv-1', '/srv/docs/todo.md')
    })
  })

  it('gives paths that differ only in case or normalization different slots', () => {
    const upper = mirrorPathFor(root, 'srv-1', '/docs/README.md') as string
    const lower = mirrorPathFor(root, 'srv-1', '/docs/readme.md') as string
    expect(path.dirname(upper).toLowerCase()).not.toBe(path.dirname(lower).toLowerCase())
    expect(mirrorKeyFor('srv-1', '/docs/caf\u00e9.md')).not.toBe(mirrorKeyFor('srv-1', '/docs/cafe\u0301.md'))
  })

  it.each([
    ['a:b?c%d.md', 'a%3Ab%3Fc%25d.md'],
    ['nul.md', '_nul.md'],
    ['COM1', '_COM1'],
    ['notes.', 'notes%2E'],
    ['draft. ', 'draft%2E%20'],
    ['console.md', 'console.md']
  ])('makes %j safe as a local file name', (remoteName, localName) => {
    expect(safeLocalName(remoteName)).toBe(localName)
  })

  it('never maps outside the server mirror directory', () => {
    expect(mirrorPathFor(root, '../escape', '/etc/passwd')).toBeNull()
    expect(mirrorPathFor(root, 'srv-1', '/')).toBeNull()
    expect(mirrorPathFor(root, 'srv-1', 'relative.md')).toBeNull()
    const normalized = mirrorPathFor(root, 'srv-1', '/../../etc/passwd') as string
    expect(path.relative(path.join(root, 'srv-1'), normalized).startsWith('..')).toBe(false)
  })

  it('ignores local paths that are not working-copy slots', () => {
    expect(parseMirrorSlot(root, path.resolve('/tmp/other/file.md'))).toBeNull()
    expect(parseMirrorSlot(root, path.join(root, 'sync-state.json'))).toBeNull()
    expect(parseMirrorSlot(root, path.join(root, 'srv-1', 'not-a-hash', 'file.md'))).toBeNull()
    expect(parseMirrorSlot(root, path.join(root, 'srv-1', mirrorKeyFor('srv-1', '/a.md'), 'x', 'a.md'))).toBeNull()
  })
})
