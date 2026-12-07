import { createHash } from 'node:crypto'
import path from 'node:path'
import { isValidId, normalizeRemotePath } from './validation'

export interface MirrorTarget {
  serverId: string
  remotePath: string
}

// Characters Windows forbids in file names, plus `%` so the encoding stays unambiguous.
// eslint-disable-next-line no-control-regex
const UNSAFE_CHARACTERS = /[<>:"/\\|?*%\u0000-\u001f]/g
// Win32 strips these from the end of a name, so `notes.` would alias `notes`.
const TRAILING_TRIMMED = /[. ]+$/
// Device names Windows resolves regardless of extension (`nul.md` is the NUL device).
const RESERVED_BASE_NAME = /^(con|prn|aux|nul|com[0-9¹²³]|lpt[0-9¹²³])$/i
const HASH_DIRECTORY = /^[0-9a-f]{32}$/

const percentEncode = (character: string): string =>
  `%${character.charCodeAt(0).toString(16).padStart(2, '0').toUpperCase()}`

/** A local file name that keeps the remote name readable (and its extension) on every platform. */
export const safeLocalName = (remoteName: string): string => {
  const encoded = remoteName
    .replace(UNSAFE_CHARACTERS, percentEncode)
    .replace(TRAILING_TRIMMED, (suffix) => [...suffix].map(percentEncode).join(''))
  const baseName = encoded.split('.')[0]
  return RESERVED_BASE_NAME.test(baseName) ? `_${encoded}` : encoded || '_'
}

/**
 * One directory per remote file, named by a hash of the exact remote path, so paths
 * differing only in case or Unicode normalization never share a local file.
 */
export const mirrorKeyFor = (serverId: string, remotePath: string): string =>
  createHash('sha256').update(`${serverId}\0${remotePath}`).digest('hex').slice(0, 32)

const isInside = (root: string, candidate: string): boolean => {
  const relative = path.relative(root, candidate)
  return !!relative && !relative.startsWith('..') && !path.isAbsolute(relative)
}

/** Returns null when the inputs could escape `<mirrorRoot>/<serverId>/`. */
export const mirrorPathFor = (
  mirrorRoot: string,
  serverId: string,
  remotePath: string
): string | null => {
  const normalized = normalizeRemotePath(remotePath)
  if (!isValidId(serverId) || !normalized || normalized === '/') return null
  const serverRoot = path.join(mirrorRoot, serverId)
  const local = path.join(
    serverRoot,
    mirrorKeyFor(serverId, normalized),
    safeLocalName(path.posix.basename(normalized))
  )
  return isInside(serverRoot, local) ? local : null
}

/** Identifies the working-copy slot a local path belongs to, without knowing its remote path. */
export const parseMirrorSlot = (
  mirrorRoot: string,
  localPath: string
): { serverId: string; key: string } | null => {
  const root = path.resolve(mirrorRoot)
  const resolved = path.resolve(localPath)
  if (!isInside(root, resolved)) return null
  const segments = path.relative(root, resolved).split(path.sep)
  if (segments.length !== 3) return null
  const [serverId, key] = segments
  return isValidId(serverId) && HASH_DIRECTORY.test(key) ? { serverId, key } : null
}
