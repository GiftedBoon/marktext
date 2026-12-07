// @vitest-environment node
import { mkdtemp, readFile, rm, stat, writeFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import type { SshServerConfig } from '@shared/types/ssh'
import { SshHopError, openSession, type SshSession } from '../../../src/main/ssh/connection'
import {
  MemoryFs,
  SSH_TEST_DROP_USER,
  SSH_TEST_PASSWORD as PASSWORD,
  startSshTestServer as startServer,
  type TestServer
} from '../../e2e/sshTestServer'
import {
  RemoteFileTooLargeError,
  listRemoteDirectory,
  readRemoteFile,
  replaceRemoteFile,
  statRemote
} from '../../../src/main/ssh/remoteFs'

vi.mock('../../../src/main/ssh/messages', () => ({
  tr: (key: string) => key,
  errorMessage: (error: unknown) => (error instanceof Error ? error.message : String(error))
}))

const { MirrorSync, MAX_REMOTE_FILE_BYTES } = await import('../../../src/main/ssh/mirrorSync')

const TODO = '/home/alice/notes/todo.md'
const trustAll = async(): Promise<boolean> => true

const config = (overrides: Partial<SshServerConfig>): SshServerConfig => ({
  id: 'target',
  name: 'Target',
  host: '127.0.0.1',
  port: 22,
  username: 'alice',
  authMethod: 'password',
  privateKeyPath: '',
  agentSocketPath: '',
  defaultDirectory: '',
  jumpServerId: null,
  ...overrides
})

describe('ssh connection over a jump host (in-process servers)', () => {
  let bastion: TestServer
  let target: TestServer
  let fs: MemoryFs
  let bastionConfig: SshServerConfig
  let targetConfig: SshServerConfig

  beforeAll(async() => {
    fs = new MemoryFs()
    bastion = await startServer({ allowTunnels: true })
    target = await startServer({ fs })
    bastionConfig = config({ id: 'bastion', name: 'Bastion', port: bastion.port })
    targetConfig = config({ port: target.port, jumpServerId: 'bastion' })
  })

  afterAll(async() => {
    await Promise.all([bastion.close(), target.close()])
  })

  it('tunnels through the jump host, verifies both host keys, and browses and reads files', async() => {
    const seen: Array<[string, string]> = []
    const session: SshSession = await openSession(
      [bastionConfig, targetConfig],
      () => ({ password: PASSWORD }),
      async(server, fingerprint) => {
        seen.push([server.id, fingerprint])
        return true
      }
    )
    try {
      expect(seen).toEqual([
        ['bastion', bastion.fingerprint],
        ['target', target.fingerprint]
      ])
      expect(session.homeDirectory).toBe('/home/alice')

      const entries = await listRemoteDirectory(session.sftp, '/home/alice')
      expect(entries.map((entry) => [entry.name, entry.isDirectory])).toEqual([
        ['notes', true],
        ['readme.txt', false]
      ])
      expect((await readRemoteFile(session.sftp, TODO, MAX_REMOTE_FILE_BYTES)).toString()).toBe('# Todo\n')
    } finally {
      session.close()
    }
  })

  it('reports which hop rejected the credentials', async() => {
    const attempt = openSession(
      [bastionConfig, targetConfig],
      (server) => ({ password: server.id === 'target' ? 'wrong' : PASSWORD }),
      trustAll
    )
    await expect(attempt).rejects.toMatchObject({ reason: 'authentication', server: { id: 'target' } })
  })

  it('stops before authenticating when a host key is not trusted', async() => {
    const attempt = openSession(
      [bastionConfig, targetConfig],
      () => ({ password: PASSWORD }),
      async(server) => server.id !== 'bastion'
    )
    await expect(attempt).rejects.toBeInstanceOf(SshHopError)
    await expect(attempt).rejects.toMatchObject({ reason: 'host-key-rejected', server: { id: 'bastion' } })
  })

  it('fails instead of hanging when a server hangs up after key exchange', async() => {
    const attempt = openSession(
      [bastionConfig, { ...targetConfig, username: SSH_TEST_DROP_USER }],
      () => ({ password: PASSWORD }),
      trustAll
    )
    await expect(attempt).rejects.toMatchObject({ reason: 'network', server: { id: 'target' } })
  })

  it('does not count time spent on the host key prompt against the handshake timeout', async() => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    try {
      const attempt = openSession([config({ port: target.port })], () => ({ password: PASSWORD }), async() => {
        await vi.advanceTimersByTimeAsync(60_000)
        return true
      })
      const session = await attempt
      session.close()
    } finally {
      vi.useRealTimers()
    }
  })

  it('notifies listeners once when the connection closes', async() => {
    const session = await openSession([config({ port: target.port })], () => ({ password: PASSWORD }), trustAll)
    let closed = 0
    session.onClose(() => closed++)
    session.close()
    session.close()
    expect(closed).toBe(1)
    expect(session.isClosed).toBe(true)
  })
})

describe('remote file transfers (in-process server)', () => {
  let server: TestServer
  let fs: MemoryFs
  let session: SshSession

  beforeEach(async() => {
    fs = new MemoryFs()
    server = await startServer({ fs })
    session = await openSession([config({ port: server.port })], () => ({ password: PASSWORD }), trustAll)
  })

  afterEach(async() => {
    session.close()
    await server.close()
  })

  it('replaces a file through a temp file, never truncating the original, and keeps its permissions', async() => {
    fs.put(TODO, '# Todo\n', 0o600)

    await replaceRemoteFile(session.sftp, TODO, Buffer.from('# Done\n'))

    expect(fs.text(TODO)).toBe('# Done\n')
    expect(fs.files.get(TODO)?.permissions).toBe(0o600)
    expect(fs.writeOpens).toHaveLength(1)
    expect(fs.writeOpens[0]).toMatch(/^\/home\/alice\/notes\/\.todo\.md\.marktext-[0-9a-f]+\.tmp$/)
    expect([...fs.files.keys()].filter((name) => name.endsWith('.tmp'))).toEqual([])
    expect((await statRemote(session.sftp, TODO)).size).toBe(7)
  })

  it('creates files that do not exist yet', async() => {
    await replaceRemoteFile(session.sftp, '/home/alice/notes/new.md', Buffer.from('new'))
    expect(fs.text('/home/alice/notes/new.md')).toBe('new')
  })

  it('stops reading once a file exceeds the size limit, even if its size was not reported', async() => {
    fs.put(TODO, Buffer.alloc(64 * 1024))
    await expect(readRemoteFile(session.sftp, TODO, 1024)).rejects.toBeInstanceOf(RemoteFileTooLargeError)
  })
})

describe('MirrorSync against an in-process server', () => {
  let server: TestServer
  let fs: MemoryFs
  let session: SshSession | undefined
  let tempDir: string
  let mirrorRoot: string
  let confirmOverwrite: ReturnType<typeof vi.fn>

  const createSync = (isConnected = true) =>
    new MirrorSync(mirrorRoot, {
      getSession: async() => (isConnected ? session : undefined),
      confirmOverwrite: confirmOverwrite as never
    })

  const downloadPath = async(sync: InstanceType<typeof MirrorSync>, remotePath = TODO): Promise<string> => {
    const result = await sync.download('srv-1', remotePath)
    if (!result.ok) throw new Error(result.error.message)
    return result.value.localPath
  }

  beforeEach(async() => {
    fs = new MemoryFs()
    server = await startServer({ fs })
    session = await openSession([config({ port: server.port })], () => ({ password: PASSWORD }), trustAll)
    tempDir = await mkdtemp(path.join(os.tmpdir(), 'mt-ssh-sync-'))
    mirrorRoot = path.join(tempDir, 'mirror')
    confirmOverwrite = vi.fn(async() => true)
  })

  afterEach(async() => {
    session?.close()
    await server.close()
    await rm(tempDir, { recursive: true, force: true })
  })

  it('downloads into a private working copy and maps it back to the remote file', async() => {
    const sync = createSync()
    const localPath = await downloadPath(sync)

    expect(path.basename(localPath)).toBe('todo.md')
    expect(await readFile(localPath, 'utf8')).toBe('# Todo\n')
    if (process.platform !== 'win32') expect((await stat(localPath)).mode & 0o777).toBe(0o600)
    expect(await sync.targetFor(localPath)).toEqual({ serverId: 'srv-1', remotePath: TODO })
    expect(await sync.targetFor(path.join(tempDir, 'todo.md'))).toBeNull()
  })

  it('keeps remote paths that differ only in case in separate working copies', async() => {
    fs.put('/home/alice/notes/README.md', 'upper')
    fs.put('/home/alice/notes/readme.md', 'lower')
    const sync = createSync()

    const upper = await downloadPath(sync, '/home/alice/notes/README.md')
    const lower = await downloadPath(sync, '/home/alice/notes/readme.md')

    expect(upper.toLowerCase()).not.toBe(lower.toLowerCase())
    expect(await readFile(upper, 'utf8')).toBe('upper')
    expect(await readFile(lower, 'utf8')).toBe('lower')
  })

  it('uploads saved changes and skips uploads when nothing changed', async() => {
    const sync = createSync()
    const localPath = await downloadPath(sync)

    expect(await sync.upload(localPath, null)).toEqual({ ok: true, value: undefined })
    expect(fs.writeOpens).toEqual([])

    await writeFile(localPath, '# Todo\n- [ ] ship\n')
    expect(await sync.upload(localPath, null)).toEqual({ ok: true, value: undefined })
    expect(fs.text(TODO)).toBe('# Todo\n- [ ] ship\n')
    expect(confirmOverwrite).not.toHaveBeenCalled()
  })

  it('asks before overwriting a file that changed on the server', async() => {
    const sync = createSync()
    const localPath = await downloadPath(sync)
    fs.put(TODO, '# Edited elsewhere\n')
    await writeFile(localPath, '# Mine\n')

    confirmOverwrite.mockResolvedValueOnce(false)
    expect(await sync.upload(localPath, 7)).toMatchObject({ ok: false, error: { code: 'failed' } })
    expect(confirmOverwrite).toHaveBeenCalledWith({ serverId: 'srv-1', remotePath: TODO }, 7)
    expect(fs.text(TODO)).toBe('# Edited elsewhere\n')

    expect(await sync.upload(localPath, 7)).toEqual({ ok: true, value: undefined })
    expect(fs.text(TODO)).toBe('# Mine\n')
  })

  it('keeps unuploaded edits on reopen unless the user discards them', async() => {
    const sync = createSync()
    const localPath = await downloadPath(sync)
    await writeFile(localPath, '# Unsynced\n')

    expect(await sync.download('srv-1', TODO)).toEqual({ ok: true, value: { localPath, hasUnsyncedChanges: true } })
    expect(await readFile(localPath, 'utf8')).toBe('# Unsynced\n')

    const discarded = await sync.download('srv-1', TODO, { discardLocalChanges: true })
    expect(discarded).toEqual({ ok: true, value: { localPath, hasUnsyncedChanges: false } })
    expect(await readFile(localPath, 'utf8')).toBe('# Todo\n')
  })

  it('remembers transfer baselines across restarts', async() => {
    const localPath = await downloadPath(createSync())
    await writeFile(localPath, '# After restart\n')

    expect(await createSync().upload(localPath, null)).toEqual({ ok: true, value: undefined })
    expect(confirmOverwrite).not.toHaveBeenCalled()
    expect(fs.text(TODO)).toBe('# After restart\n')
  })

  it('queues uploads made while disconnected and retries them after reconnecting', async() => {
    const sync = createSync()
    const localPath = await downloadPath(sync)
    await writeFile(localPath, '# Offline edit\n')
    const liveSession = session
    session = undefined

    expect(await sync.upload(localPath, null)).toMatchObject({ ok: false, error: { code: 'not-connected' } })
    expect(fs.text(TODO)).toBe('# Todo\n')

    session = liveSession
    expect(await sync.retryPendingUploads('srv-1', null)).toEqual([{ ok: true, value: undefined }])
    expect(fs.text(TODO)).toBe('# Offline edit\n')
    expect(await sync.retryPendingUploads('srv-1', null)).toEqual([])
  })

  it('reports when an upload is still running and when it has finished', async() => {
    const sync = createSync()
    const localPath = await downloadPath(sync)
    await writeFile(localPath, '# Busy\n')

    const upload = sync.upload(localPath, null)
    expect(sync.isBusy).toBe(true)
    await sync.whenIdle()

    expect(sync.isBusy).toBe(false)
    expect(fs.text(TODO)).toBe('# Busy\n')
    await upload
  })

  it('refuses files above the size limit', async() => {
    fs.put('/home/alice/big.md', Buffer.alloc(MAX_REMOTE_FILE_BYTES + 1))
    expect(await createSync().download('srv-1', '/home/alice/big.md')).toMatchObject({
      ok: false,
      error: { code: 'too-large' }
    })
  })

  it('removes the working copies and baselines of a deleted server', async() => {
    const sync = createSync()
    const localPath = await downloadPath(sync)

    await sync.forgetServer('srv-1')

    await expect(stat(localPath)).rejects.toMatchObject({ code: 'ENOENT' })
    expect(await sync.targetFor(localPath)).toBeNull()
  })

  it('starts over with fresh baselines when the sync state file is unreadable', async() => {
    const localPath = await downloadPath(createSync())
    await writeFile(path.join(mirrorRoot, 'sync-state.json'), '{ not json')

    const sync = createSync()
    expect(await sync.targetFor(localPath)).toBeNull()
    expect((await sync.download('srv-1', TODO)).ok).toBe(true)
    expect(await sync.targetFor(localPath)).toEqual({ serverId: 'srv-1', remotePath: TODO })
  })
})
