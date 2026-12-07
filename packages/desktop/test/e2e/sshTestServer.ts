import net from 'node:net'
import path from 'node:path'
import { Server, utils, type Connection, type SFTPWrapper } from 'ssh2'
import { hostKeyFingerprint } from '../../src/main/ssh/connection'

/** In-process SSH/SFTP servers for exercising the SSH remote feature without a real host. */
const { OPEN_MODE, STATUS_CODE } = utils.sftp
export const SSH_TEST_PASSWORD = 'correct horse'
// Logging in as this user makes the server hang up after key exchange, without an error.
export const SSH_TEST_DROP_USER = 'dropper'
const FILE_TYPE = 0o100000
const DIRECTORY_MODE = 0o040755
const DEFAULT_FILE_PERMISSIONS = 0o644

export interface MemoryFile {
  data: Buffer
  mtime: number
  permissions: number
}

export class MemoryFs {
  readonly directories = new Set(['/', '/home', '/home/alice', '/home/alice/notes'])
  readonly files = new Map<string, MemoryFile>()
  // Every path the server opened for writing, in order, to observe how clients replace files.
  readonly writeOpens: string[] = []
  private clock = 1_700_000_000

  constructor() {
    this.put('/home/alice/notes/todo.md', '# Todo\n')
    this.put('/home/alice/readme.txt', 'hi')
  }

  /** Writes a file as another program on the server would, with a newer modification time. */
  put(filePath: string, content: string | Buffer, permissions = DEFAULT_FILE_PERMISSIONS): void {
    this.files.set(filePath, { data: Buffer.from(content), mtime: this.tick(), permissions })
  }

  text(filePath: string): string | undefined {
    return this.files.get(filePath)?.data.toString()
  }

  tick(): number {
    this.clock += 1
    return this.clock
  }

  attrs(filePath: string) {
    const file = this.files.get(filePath)
    if (file) {
      return {
        mode: FILE_TYPE | file.permissions,
        size: file.data.length,
        uid: 0,
        gid: 0,
        atime: file.mtime,
        mtime: file.mtime
      }
    }
    if (this.directories.has(filePath)) return { mode: DIRECTORY_MODE, size: 0, uid: 0, gid: 0, atime: 0, mtime: 0 }
    return null
  }

  children(directory: string): string[] {
    const prefix = directory === '/' ? '/' : `${directory}/`
    return [...this.directories, ...this.files.keys()].filter(
      (entry) => entry !== directory && entry.startsWith(prefix) && !entry.slice(prefix.length).includes('/')
    )
  }
}

const serveSftp = (sftp: SFTPWrapper, fs: MemoryFs): void => {
  const handles = new Map<number, { path: string; listed?: boolean }>()
  let nextHandle = 0
  const handleFor = (filePath: string): Buffer => {
    const id = nextHandle++
    handles.set(id, { path: filePath })
    const buffer = Buffer.alloc(4)
    buffer.writeUInt32BE(id)
    return buffer
  }
  const lookup = (handle: Buffer) => handles.get(handle.readUInt32BE(0))
  const sendAttrs = (reqid: number, filePath: string) => {
    const attrs = fs.attrs(filePath)
    if (attrs) sftp.attrs(reqid, attrs)
    else sftp.status(reqid, STATUS_CODE.NO_SUCH_FILE)
  }
  const setPermissions = (reqid: number, filePath: string, mode: number | undefined) => {
    const file = fs.files.get(filePath)
    if (!file) {
      sftp.status(reqid, STATUS_CODE.NO_SUCH_FILE)
      return
    }
    if (mode !== undefined) fs.files.set(filePath, { ...file, permissions: mode & 0o7777 })
    sftp.status(reqid, STATUS_CODE.OK)
  }

  sftp.on('REALPATH', (reqid, filePath) => {
    const resolved = filePath === '.' ? '/home/alice' : path.posix.normalize(filePath)
    sftp.name(reqid, [{ filename: resolved, longname: resolved, attrs: {} as never }])
  })
  sftp.on('STAT', sendAttrs)
  sftp.on('LSTAT', sendAttrs)
  sftp.on('FSTAT', (reqid, handle) => sendAttrs(reqid, lookup(handle)?.path ?? ''))
  sftp.on('OPENDIR', (reqid, filePath) => {
    if (fs.directories.has(filePath)) sftp.handle(reqid, handleFor(filePath))
    else sftp.status(reqid, STATUS_CODE.NO_SUCH_FILE)
  })
  sftp.on('READDIR', (reqid, handle) => {
    const entry = lookup(handle)
    if (!entry || entry.listed) {
      sftp.status(reqid, STATUS_CODE.EOF)
      return
    }
    entry.listed = true
    sftp.name(
      reqid,
      fs.children(entry.path).map((child) => {
        const filename = child.slice(child.lastIndexOf('/') + 1)
        return { filename, longname: filename, attrs: fs.attrs(child) as never }
      })
    )
  })
  sftp.on('OPEN', (reqid, filePath, flags, attrs) => {
    if (flags & OPEN_MODE.WRITE) {
      fs.writeOpens.push(filePath)
      const permissions = attrs?.mode !== undefined ? attrs.mode & 0o7777 : DEFAULT_FILE_PERMISSIONS
      // Emulate a 022 umask so clients have to restore permissions explicitly.
      fs.files.set(filePath, { data: Buffer.alloc(0), mtime: fs.tick(), permissions: permissions & ~0o022 })
    }
    if (fs.files.has(filePath)) sftp.handle(reqid, handleFor(filePath))
    else sftp.status(reqid, STATUS_CODE.NO_SUCH_FILE)
  })
  sftp.on('READ', (reqid, handle, offset, length) => {
    const file = fs.files.get(lookup(handle)?.path ?? '')
    if (!file || offset >= file.data.length) sftp.status(reqid, STATUS_CODE.EOF)
    else sftp.data(reqid, file.data.subarray(offset, offset + length))
  })
  sftp.on('WRITE', (reqid, handle, offset, data) => {
    const filePath = lookup(handle)?.path ?? ''
    const file = fs.files.get(filePath)
    if (!file) {
      sftp.status(reqid, STATUS_CODE.FAILURE)
      return
    }
    const next = Buffer.alloc(Math.max(file.data.length, offset + data.length))
    file.data.copy(next)
    data.copy(next, offset)
    fs.files.set(filePath, { ...file, data: next })
    sftp.status(reqid, STATUS_CODE.OK)
  })
  sftp.on('SETSTAT', (reqid, filePath, attrs) => setPermissions(reqid, filePath, attrs.mode))
  sftp.on('FSETSTAT', (reqid, handle, attrs) => setPermissions(reqid, lookup(handle)?.path ?? '', attrs.mode))
  sftp.on('REMOVE', (reqid, filePath) => {
    const existed = fs.files.delete(filePath)
    sftp.status(reqid, existed ? STATUS_CODE.OK : STATUS_CODE.NO_SUCH_FILE)
  })
  // SFTP v3 RENAME, like OpenSSH, refuses to replace an existing file.
  sftp.on('RENAME', (reqid, from, to) => {
    const file = fs.files.get(from)
    if (!file || fs.files.has(to)) {
      sftp.status(reqid, STATUS_CODE.FAILURE)
      return
    }
    fs.files.delete(from)
    fs.files.set(to, file)
    sftp.status(reqid, STATUS_CODE.OK)
  })
  sftp.on('CLOSE', (reqid, handle) => {
    handles.delete(handle.readUInt32BE(0))
    sftp.status(reqid, STATUS_CODE.OK)
  })
}

export interface TestServer {
  port: number
  fingerprint: string
  close(): Promise<void>
}

export const startSshTestServer = async(options: { fs?: MemoryFs; allowTunnels?: boolean }): Promise<TestServer> => {
  const hostKey = utils.generateKeyPairSync('ed25519')
  const parsed = utils.parseKey(hostKey.private)
  if (parsed instanceof Error) throw parsed
  const fingerprint = hostKeyFingerprint(parsed.getPublicSSH())
  const connections = new Set<Connection>()

  const server = new Server({ hostKeys: [hostKey.private] }, (client) => {
    connections.add(client)
    client.on('error', () => {})
    client.on('authentication', (ctx) => {
      if (ctx.username === SSH_TEST_DROP_USER) client.end()
      else if (ctx.method === 'password' && ctx.username === 'alice' && ctx.password === SSH_TEST_PASSWORD) ctx.accept()
      else ctx.reject(['password'])
    })
    client.on('ready', () => {
      client.on('session', (accept) => {
        accept().on('sftp', (acceptSftp) => {
          if (options.fs) serveSftp(acceptSftp(), options.fs)
        })
      })
      client.on('tcpip', (accept, reject, info) => {
        if (!options.allowTunnels) {
          reject()
          return
        }
        const socket = net.connect(info.destPort, info.destIP)
        socket.on('error', () => {})
        socket.once('connect', () => {
          const channel = accept()
          channel.pipe(socket).pipe(channel)
        })
      })
    })
  })

  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
  const { port } = server.address() as net.AddressInfo
  return {
    port,
    fingerprint,
    close: () =>
      new Promise<void>((resolve) => {
        for (const client of connections) client.end()
        server.close(() => resolve())
      })
  }
}
