import { mkdir, readFile, rename, rm, writeFile } from 'node:fs/promises'
import path from 'node:path'
import { contentSha256 } from 'common/filesystem'
import type { SshResult } from '@shared/types/ssh'
import { AtomicJsonFile } from '../applicationState/atomicJsonFile'
import type { SshSession } from './connection'
import { errorMessage, tr } from './messages'
import { mirrorKeyFor, mirrorPathFor, parseMirrorSlot, type MirrorTarget } from './mirror'
import {
  RemoteFileTooLargeError,
  readRemoteFile,
  replaceRemoteFile,
  statRemote,
  statRemoteIfExists,
  type RemoteFileStat
} from './remoteFs'
import { SerialQueue } from './serialQueue'
import { fail, isValidId, normalizeRemotePath, ok } from './validation'

/** Larger files are unlikely to be Markdown and would block the editor while transferring. */
export const MAX_REMOTE_FILE_BYTES = 10 * 1024 * 1024

// Working copies hold remote content that other local users must not read.
const PRIVATE_FILE_MODE = 0o600
const PRIVATE_DIRECTORY_MODE = 0o700

/** Remote state at the last transfer, plus the local bytes that matched it. */
export interface SyncRecord {
  serverId: string
  remotePath: string
  remoteMtimeSeconds: number
  remoteSize: number
  localSha256: string
}

export interface SyncState {
  version: 1
  // Keyed by `${serverId}/${mirrorKey}`, the working-copy slot of the remote file.
  files: Record<string, SyncRecord>
}

export interface DownloadResult {
  localPath: string
  // True when the local copy holds saved edits that never reached the server; it was kept.
  hasUnsyncedChanges: boolean
}

export interface DownloadOptions {
  // Replace a working copy even when it holds edits that were never uploaded.
  discardLocalChanges?: boolean
}

export interface MirrorSyncDeps {
  getSession(serverId: string): Promise<SshSession | undefined>
  // Asked before replacing a remote file that changed since it was downloaded.
  confirmOverwrite(target: MirrorTarget, windowId: number | null): Promise<boolean>
}

const slotKey = (serverId: string, key: string): string => `${serverId}/${key}`
const recordKeyFor = ({ serverId, remotePath }: MirrorTarget): string =>
  slotKey(serverId, mirrorKeyFor(serverId, remotePath))

const isSyncRecord = (value: unknown): value is SyncRecord => {
  if (!value || typeof value !== 'object') return false
  const record = value as Record<string, unknown>
  return (
    isValidId(record.serverId) &&
    typeof record.remotePath === 'string' &&
    normalizeRemotePath(record.remotePath) === record.remotePath &&
    typeof record.remoteMtimeSeconds === 'number' &&
    typeof record.remoteSize === 'number' &&
    typeof record.localSha256 === 'string'
  )
}

export const parseSyncState = (value: unknown): SyncState => {
  const source = value && typeof value === 'object' ? (value as Record<string, unknown>) : {}
  if (source.version !== 1) throw new Error('Unsupported SSH sync state')
  const files = source.files && typeof source.files === 'object' ? source.files : {}
  const valid = Object.entries(files).filter(
    (entry): entry is [string, SyncRecord] => isSyncRecord(entry[1]) && entry[0] === recordKeyFor(entry[1])
  )
  return { version: 1, files: Object.fromEntries(valid) }
}

const emptySyncState = (): SyncState => ({ version: 1, files: {} })

const readLocalIfExists = async(localPath: string): Promise<Buffer | null> => {
  try {
    return await readFile(localPath)
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return null
    throw error
  }
}

const remoteMatches = (remote: RemoteFileStat, record: SyncRecord): boolean =>
  remote.mtimeSeconds === record.remoteMtimeSeconds && remote.size === record.remoteSize

/** Keeps local working copies of remote files and pushes saved copies back over SFTP. */
export class MirrorSync {
  private readonly _stateFilePath: string
  private _stateFile: AtomicJsonFile<SyncState>
  private _state: SyncState | null = null
  // Transfers of different files run concurrently; their state updates must not interleave.
  private readonly _stateWrites = new SerialQueue()
  private readonly _queues = new Map<string, Promise<unknown>>()
  // Transfers still running per server, so quitting or disconnecting can wait for them.
  private readonly _active = new Map<string, Set<Promise<unknown>>>()
  // Uploads still resolving which remote file they belong to.
  private readonly _resolving = new Set<Promise<unknown>>()
  // Saved working copies that could not be uploaded because the server was unreachable.
  private readonly _pendingUploads = new Map<string, Set<string>>()

  constructor(
    private readonly _root: string,
    private readonly _deps: MirrorSyncDeps
  ) {
    this._stateFilePath = path.join(_root, 'sync-state.json')
    this._stateFile = this._createStateFile()
  }

  private _createStateFile(): AtomicJsonFile<SyncState> {
    return new AtomicJsonFile(this._stateFilePath, parseSyncState, emptySyncState)
  }

  /** Resolves the remote file a working copy belongs to; null for any other local path. */
  async targetFor(localPath: string): Promise<MirrorTarget | null> {
    const slot = parseMirrorSlot(this._root, localPath)
    if (!slot) return null
    const record = (await this._records()).files[slotKey(slot.serverId, slot.key)]
    if (!record) return null
    return mirrorPathFor(this._root, record.serverId, record.remotePath) === path.resolve(localPath)
      ? { serverId: record.serverId, remotePath: record.remotePath }
      : null
  }

  /** An unreadable state file is set aside so syncing keeps working with fresh baselines. */
  private async _records(): Promise<SyncState> {
    if (this._state) return this._state
    const result = await this._stateFile.load()
    if (result.status === 'read-only-defaulted') {
      await rename(this._stateFilePath, `${this._stateFilePath}.${Date.now()}.bak`).catch(() => {})
      this._stateFile = this._createStateFile()
      this._state = emptySyncState()
    } else {
      this._state = result.value
    }
    return this._state
  }

  private _update(change: (current: SyncState) => SyncState): Promise<void> {
    return this._stateWrites.run(async() => {
      const next = change(await this._records())
      await this._stateFile.write(next)
      this._state = next
    })
  }

  private _setRecord(record: SyncRecord): Promise<void> {
    return this._update((current) => ({ ...current, files: { ...current.files, [recordKeyFor(record)]: record } }))
  }

  /** Transfers for one remote file run one at a time, in request order. */
  private _serialize<T>(target: MirrorTarget, task: () => Promise<T>): Promise<T> {
    const key = recordKeyFor(target)
    const run = (this._queues.get(key) ?? Promise.resolve()).then(task)
    const settled = run.catch(() => undefined)
    this._queues.set(key, settled)
    const active = this._active.get(target.serverId) ?? new Set()
    active.add(settled)
    this._active.set(target.serverId, active)
    void settled.then(() => {
      if (this._queues.get(key) === settled) this._queues.delete(key)
      active.delete(settled)
    })
    return run
  }

  get isBusy(): boolean {
    return this._resolving.size > 0 || [...this._active.values()].some((active) => active.size > 0)
  }

  /** Waits for every queued transfer, or only those of one server. */
  async whenIdle(serverId?: string): Promise<void> {
    const sets = serverId ? [this._active.get(serverId) ?? new Set()] : [...this._active.values()]
    // An upload whose server is not known yet may belong to any server.
    const pending = [...this._resolving, ...sets.flatMap((active) => [...active])]
    if (pending.length === 0) return
    await Promise.all(pending)
    await this.whenIdle(serverId)
  }

  download(serverId: string, remotePath: string, options: DownloadOptions = {}): Promise<SshResult<DownloadResult>> {
    const normalized = normalizeRemotePath(remotePath)
    const localPath = normalized ? mirrorPathFor(this._root, serverId, normalized) : null
    if (!normalized || !localPath) return Promise.resolve(fail('invalid-input', tr('sideBar.remote.errors.invalidPath')))
    const target = { serverId, remotePath: normalized }
    return this._serialize(target, () => this._download(target, localPath, options)).catch((error) =>
      error instanceof RemoteFileTooLargeError
        ? fail('too-large', tr('sideBar.remote.errors.tooLarge'))
        : fail('failed', tr('sideBar.remote.errors.downloadFailed', { reason: errorMessage(error) }))
    )
  }

  private async _download(
    target: MirrorTarget,
    localPath: string,
    options: DownloadOptions
  ): Promise<SshResult<DownloadResult>> {
    const session = await this._deps.getSession(target.serverId)
    if (!session) return fail('not-connected', tr('sideBar.remote.errors.notConnected'))
    const remote = await statRemote(session.sftp, target.remotePath)
    if (!remote.isFile) return fail('invalid-input', tr('sideBar.remote.errors.notAFile'))
    if (remote.size > MAX_REMOTE_FILE_BYTES) return fail('too-large', tr('sideBar.remote.errors.tooLarge'))

    const record = (await this._records()).files[recordKeyFor(target)]
    const local = await readLocalIfExists(localPath)
    const hasLocalEdits = !!record && !!local && contentSha256(local) !== record.localSha256
    if (hasLocalEdits && !options.discardLocalChanges) return ok({ localPath, hasUnsyncedChanges: true })
    if (record && local && !hasLocalEdits && remoteMatches(remote, record))
      return ok({ localPath, hasUnsyncedChanges: false })

    const data = await readRemoteFile(session.sftp, target.remotePath, MAX_REMOTE_FILE_BYTES)
    await mkdir(path.dirname(localPath), { recursive: true, mode: PRIVATE_DIRECTORY_MODE })
    await writeFile(localPath, data, { mode: PRIVATE_FILE_MODE })
    await this._setRecord({
      ...target,
      remoteMtimeSeconds: remote.mtimeSeconds,
      remoteSize: data.length,
      localSha256: contentSha256(data)
    })
    this._pendingUploads.get(target.serverId)?.delete(localPath)
    return ok({ localPath, hasUnsyncedChanges: false })
  }

  /** Uploads a saved working copy; a no-op when neither side changed since the last transfer. */
  upload(localPath: string, windowId: number | null): Promise<SshResult<void>> {
    const run = this._resolveAndUpload(localPath, windowId)
    const settled = run.catch(() => undefined)
    this._resolving.add(settled)
    void settled.then(() => this._resolving.delete(settled))
    return run
  }

  private async _resolveAndUpload(localPath: string, windowId: number | null): Promise<SshResult<void>> {
    const target = await this.targetFor(localPath)
    if (!target) return ok(undefined)
    const result = await this._serialize(target, () => this._upload(target, localPath, windowId)).catch((error) =>
      fail<void>('failed', tr('sideBar.remote.errors.uploadFailed', { path: target.remotePath, reason: errorMessage(error) }))
    )
    const pending = this._pendingUploads.get(target.serverId) ?? new Set<string>()
    if (!result.ok && result.error.code === 'not-connected') pending.add(localPath)
    else pending.delete(localPath)
    this._pendingUploads.set(target.serverId, pending)
    return result
  }

  private async _upload(target: MirrorTarget, localPath: string, windowId: number | null): Promise<SshResult<void>> {
    const session = await this._deps.getSession(target.serverId)
    if (!session)
      return fail('not-connected', tr('sideBar.remote.errors.uploadNotConnected', { path: target.remotePath }))
    const data = await readFile(localPath)
    const localSha256 = contentSha256(data)
    const record = (await this._records()).files[recordKeyFor(target)]
    const remote = await statRemoteIfExists(session.sftp, target.remotePath)

    const remoteUnchanged = !!record && !!remote && remoteMatches(remote, record)
    if (remoteUnchanged && record.localSha256 === localSha256) return ok(undefined)
    // Unknown baselines (a working copy without a record) also need consent before replacing.
    if (remote && !remoteUnchanged) {
      const confirmed = await this._deps.confirmOverwrite(target, windowId)
      if (!confirmed) return fail('failed', tr('sideBar.remote.errors.uploadSkipped', { path: target.remotePath }))
    }

    await replaceRemoteFile(session.sftp, target.remotePath, data)
    const written = await statRemote(session.sftp, target.remotePath)
    await this._setRecord({
      ...target,
      remoteMtimeSeconds: written.mtimeSeconds,
      remoteSize: written.size,
      localSha256
    })
    return ok(undefined)
  }

  /** Retries uploads that failed only because the server was unreachable. */
  async retryPendingUploads(serverId: string, windowId: number | null): Promise<Array<SshResult<void>>> {
    const pending = [...(this._pendingUploads.get(serverId) ?? [])]
    const results: Array<SshResult<void>> = []
    for (const localPath of pending) results.push(await this.upload(localPath, windowId))
    return results
  }

  /** Deletes the working copies and transfer baselines of a removed server. */
  async forgetServer(serverId: string): Promise<void> {
    if (!isValidId(serverId)) return
    await this.whenIdle(serverId)
    await this._update((current) => ({
      ...current,
      files: Object.fromEntries(Object.entries(current.files).filter(([, record]) => record.serverId !== serverId))
    }))
    this._pendingUploads.delete(serverId)
    await rm(path.join(this._root, serverId), { recursive: true, force: true })
  }
}
