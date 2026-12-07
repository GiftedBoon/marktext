import { randomBytes } from 'node:crypto'
import path from 'node:path'
import type { FileEntryWithStats, SFTPWrapper, Stats } from 'ssh2'
import type { SshRemoteEntry } from '@shared/types/ssh'

export interface RemoteFileStat {
  isFile: boolean
  isDirectory: boolean
  size: number
  // SFTP v3 reports whole seconds.
  mtimeSeconds: number
  // Permission bits only, without the file type.
  permissions: number
}

const PERMISSION_BITS = 0o7777
const DEFAULT_NEW_FILE_MODE = 0o644

/** Raised when a remote file grows past the caller's limit while it is being read. */
export class RemoteFileTooLargeError extends Error {
  constructor() {
    super('Remote file is too large')
    this.name = 'RemoteFileTooLargeError'
  }
}

const toStat = (stats: Stats): RemoteFileStat => ({
  isFile: stats.isFile(),
  isDirectory: stats.isDirectory(),
  size: stats.size,
  mtimeSeconds: stats.mtime,
  permissions: stats.mode & PERMISSION_BITS
})

export const statRemote = (sftp: SFTPWrapper, remotePath: string): Promise<RemoteFileStat> =>
  new Promise((resolve, reject) => {
    sftp.stat(remotePath, (error, stats) => (error ? reject(error) : resolve(toStat(stats))))
  })

// SFTP status code 2 is SSH_FX_NO_SUCH_FILE.
export const isNoSuchFile = (error: unknown): boolean =>
  !!error && typeof error === 'object' && (error as { code?: unknown }).code === 2

/** Like statRemote, but resolves to null when the path does not exist. */
export const statRemoteIfExists = async(
  sftp: SFTPWrapper,
  remotePath: string
): Promise<RemoteFileStat | null> => {
  try {
    return await statRemote(sftp, remotePath)
  } catch (error) {
    if (isNoSuchFile(error)) return null
    throw error
  }
}

export const realpathRemote = (sftp: SFTPWrapper, remotePath: string): Promise<string> =>
  new Promise((resolve, reject) => {
    sftp.realpath(remotePath, (error, resolved) => (error ? reject(error) : resolve(resolved)))
  })

/** Reads at most maxBytes; servers may report size 0 for files that still have content. */
export const readRemoteFile = (sftp: SFTPWrapper, remotePath: string, maxBytes: number): Promise<Buffer> =>
  new Promise((resolve, reject) => {
    const chunks: Buffer[] = []
    let total = 0
    const stream = sftp.createReadStream(remotePath)
    stream.on('data', (chunk: Buffer) => {
      total += chunk.length
      if (total > maxBytes) {
        stream.destroy()
        reject(new RemoteFileTooLargeError())
        return
      }
      chunks.push(chunk)
    })
    stream.once('error', reject)
    stream.once('end', () => resolve(Buffer.concat(chunks)))
  })

const writeFile = (sftp: SFTPWrapper, remotePath: string, data: Buffer, mode: number): Promise<void> =>
  new Promise((resolve, reject) => {
    sftp.writeFile(remotePath, data, { mode }, (error) => (error ? reject(error) : resolve()))
  })

const chmod = (sftp: SFTPWrapper, remotePath: string, mode: number): Promise<void> =>
  new Promise((resolve, reject) => {
    sftp.chmod(remotePath, mode, (error) => (error ? reject(error) : resolve()))
  })

const unlink = (sftp: SFTPWrapper, remotePath: string): Promise<void> =>
  new Promise((resolve, reject) => {
    sftp.unlink(remotePath, (error) => (error ? reject(error) : resolve()))
  })

const supportsPosixRename = (sftp: SFTPWrapper): boolean => {
  const extensions = (sftp as unknown as { _extensions?: Record<string, string> })._extensions
  return extensions?.['posix-rename@openssh.com'] === '1'
}

const rename = (sftp: SFTPWrapper, from: string, to: string, isAtomic: boolean): Promise<void> =>
  new Promise((resolve, reject) => {
    const done = (error?: Error | null): void => (error ? reject(error) : resolve())
    if (isAtomic) sftp.ext_openssh_rename(from, to, done)
    else sftp.rename(from, to, done)
  })

/**
 * Replaces a remote file without ever truncating it first: the content goes to a sibling
 * temp file that is renamed over the target. Symlinks are followed so the link survives.
 */
export const replaceRemoteFile = async(sftp: SFTPWrapper, remotePath: string, data: Buffer): Promise<void> => {
  const existing = await statRemoteIfExists(sftp, remotePath)
  const target = existing ? await realpathRemote(sftp, remotePath) : remotePath
  const mode = existing?.permissions ?? DEFAULT_NEW_FILE_MODE
  const temp = path.posix.join(
    path.posix.dirname(target),
    `.${path.posix.basename(target)}.marktext-${randomBytes(4).toString('hex')}.tmp`
  )
  await writeFile(sftp, temp, data, mode)
  try {
    // The open mode is masked by the server umask; restore the original permissions exactly.
    await chmod(sftp, temp, mode)
    const isAtomic = supportsPosixRename(sftp)
    // Plain SFTP v3 rename refuses to replace an existing file.
    if (existing && !isAtomic) await unlink(sftp, target)
    await rename(sftp, temp, target, isAtomic)
  } catch (error) {
    await unlink(sftp, temp).catch(() => {})
    throw error
  }
}

const readdirRaw = (sftp: SFTPWrapper, directory: string): Promise<FileEntryWithStats[]> =>
  new Promise((resolve, reject) => {
    sftp.readdir(directory, (error, list) => (error ? reject(error) : resolve(list)))
  })

const compareEntries = (a: SshRemoteEntry, b: SshRemoteEntry): number => {
  if (a.isDirectory !== b.isDirectory) return a.isDirectory ? -1 : 1
  return a.name.localeCompare(b.name, undefined, { numeric: true, sensitivity: 'base' })
}

/** Lists a directory with symbolic links resolved, so linked folders can be expanded. */
export const listRemoteDirectory = async(
  sftp: SFTPWrapper,
  directory: string
): Promise<SshRemoteEntry[]> => {
  const list = await readdirRaw(sftp, directory)
  const entries = await Promise.all(
    list
      // A name with `/` would address a different path, so it cannot be a real entry.
      .filter((item) => item.filename !== '.' && item.filename !== '..' && !item.filename.includes('/'))
      .map(async(item): Promise<SshRemoteEntry> => {
        const entryPath = path.posix.join(directory, item.filename)
        const isSymbolicLink = item.attrs.isSymbolicLink()
        // A dangling link is listed as a plain file that cannot be opened.
        const target = isSymbolicLink ? await statRemoteIfExists(sftp, entryPath).catch(() => null) : null
        return {
          name: item.filename,
          path: entryPath,
          isDirectory: target ? target.isDirectory : item.attrs.isDirectory(),
          isSymbolicLink,
          size: target ? target.size : item.attrs.size,
          mtimeMs: (target ? target.mtimeSeconds : item.attrs.mtime) * 1000
        }
      })
  )
  return entries.sort(compareEntries)
}
