// @vitest-environment node
import { mkdtemp, readFile, rm, symlink, writeFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  CSV_EXTENSIONS,
  SUPPORTED_DOCUMENT_EXTENSIONS,
  SUPPORTED_DOCUMENT_INCLUSIONS,
  hasCsvExtension,
  hasSupportedDocumentExtension,
  isCsvFile,
  isSupportedDocumentFile
} from 'common/filesystem/paths'
import { parseCsv, serializeCsv } from 'common/csv'
import type { SshServerConfig } from '@shared/types/ssh'
import { openSession, type SshSession } from '../../../src/main/ssh/connection'
import { listRemoteDirectory, readRemoteFile } from '../../../src/main/ssh/remoteFs'
import {
  MemoryFs,
  SSH_TEST_PASSWORD as PASSWORD,
  startSshTestServer as startServer,
  type TestServer
} from '../../e2e/sshTestServer'

vi.mock('ced', () => ({ default: () => 'UTF8' }))
vi.mock('../../../src/main/ssh/messages', () => ({
  tr: (key: string) => key,
  errorMessage: (error: unknown) => (error instanceof Error ? error.message : String(error))
}))

const {
  loadMarkdownFile,
  normalizeCliMarkdownPath,
  normalizeMarkdownPath,
  writeMarkdownFile
} = await import('../../../src/main/filesystem/markdown')
const { MirrorSync, MAX_REMOTE_FILE_BYTES } = await import('../../../src/main/ssh/mirrorSync')

describe('CSV path recognition and local IO', () => {
  let tmpDir: string

  beforeEach(async() => {
    tmpDir = await mkdtemp(path.join(os.tmpdir(), 'marktext-csv-'))
  })

  afterEach(async() => {
    await rm(tmpDir, { recursive: true, force: true })
  })

  it('recognizes .csv extensions case-insensitively and includes them in supported documents', () => {
    expect(CSV_EXTENSIONS).toContain('csv')
    expect(SUPPORTED_DOCUMENT_EXTENSIONS).toContain('csv')
    expect(SUPPORTED_DOCUMENT_INCLUSIONS).toContain('*.csv')

    expect(hasCsvExtension('report.csv')).toBe(true)
    expect(hasCsvExtension('REPORT.CSV')).toBe(true)
    expect(hasCsvExtension('notes.md')).toBe(false)
    expect(hasSupportedDocumentExtension('report.csv')).toBe(true)
    expect(hasSupportedDocumentExtension('notes.md')).toBe(true)
    expect(hasSupportedDocumentExtension('archive.zip')).toBe(false)
  })

  it('accepts local CSV files, symlinks, and pending CLI CSV paths', async() => {
    const csvPath = path.join(tmpDir, 'data.csv')
    const linkPath = path.join(tmpDir, 'link.csv')
    const missingCsvPath = path.join(tmpDir, 'new-sheet.csv')

    await writeFile(csvPath, 'col1,col2\n1,2\n', 'utf8')
    await symlink(csvPath, linkPath)

    expect(isCsvFile(csvPath)).toBe(true)
    expect(isCsvFile(linkPath)).toBe(true)
    expect(isSupportedDocumentFile(csvPath)).toBe(true)
    expect(normalizeMarkdownPath(csvPath)).toEqual({ isDir: false, path: csvPath })

    const pending = normalizeCliMarkdownPath(missingCsvPath)
    expect(pending).toEqual({ isDir: false, path: missingCsvPath, allowMissing: true })
  })

  it('preserves UTF-8 BOM and CRLF line endings when reading and saving a local CSV file', async() => {
    const csvPath = path.join(tmpDir, 'excel.csv')
    const initial = Buffer.concat([Buffer.from([0xef, 0xbb, 0xbf]), Buffer.from('Item,Price\r\nApple,1.5\r\n', 'utf8')])
    await writeFile(csvPath, initial)

    const loaded = await loadMarkdownFile(csvPath, 'lf', true, 2, false)
    expect(loaded.encoding.isBom).toBe(true)
    expect(loaded.lineEnding).toBe('crlf')
    expect(loaded.adjustLineEndingOnSave).toBe(true)

    const grid = parseCsv(loaded.markdown)
    grid.push(['Orange', '2.0'])
    const updatedText = serializeCsv(grid) + '\n'

    await writeMarkdownFile(csvPath, updatedText, {
      encoding: loaded.encoding,
      lineEnding: loaded.lineEnding,
      adjustLineEndingOnSave: loaded.adjustLineEndingOnSave
    })

    const savedBytes = await readFile(csvPath)
    expect(savedBytes.subarray(0, 3)).toEqual(Buffer.from([0xef, 0xbb, 0xbf]))
    expect(savedBytes.subarray(3).toString('utf8')).toBe('Item,Price\r\nApple,1.5\r\nOrange,2.0\r\n')
  })
})

describe('remote SSH CSV browsing, downloading, editing, and uploading', () => {
  let server: TestServer
  let fs: MemoryFs
  let session: SshSession
  let mirrorDir: string

  const REMOTE_CSV = '/home/alice/notes/metrics.csv'

  beforeAll(async() => {
    fs = new MemoryFs()
    fs.put(REMOTE_CSV, 'metric,value\nlatency,12\nqps,450\n')
    server = await startServer({ fs })
    const serverConfig: SshServerConfig = {
      id: 'csv-server',
      name: 'CSV Server',
      host: '127.0.0.1',
      port: server.port,
      username: 'alice',
      authMethod: 'password',
      privateKeyPath: '',
      agentSocketPath: '',
      defaultDirectory: '',
      jumpServerId: null
    }
    session = await openSession([serverConfig], () => ({ password: PASSWORD }), async() => true)
  })

  afterAll(async() => {
    session?.close()
    await server?.close()
  })

  beforeEach(async() => {
    mirrorDir = await mkdtemp(path.join(os.tmpdir(), 'marktext-ssh-csv-'))
  })

  afterEach(async() => {
    await rm(mirrorDir, { recursive: true, force: true })
  })

  it('lists, downloads, edits, and syncs a remote CSV file back over SFTP', async() => {
    const entries = await listRemoteDirectory(session.sftp, '/home/alice/notes')
    const csvEntry = entries.find((entry) => entry.name === 'metrics.csv')
    expect(csvEntry).toBeDefined()
    if (!csvEntry) return
    expect(hasSupportedDocumentExtension(csvEntry.name)).toBe(true)

    const mirror = new MirrorSync(mirrorDir, {
      getSession: async(id) => (id === 'csv-server' ? session : undefined),
      confirmOverwrite: async() => true
    })

    const downloaded = await mirror.download('csv-server', REMOTE_CSV)
    expect(downloaded.ok).toBe(true)
    if (!downloaded.ok) return

    expect(hasCsvExtension(downloaded.value.localPath)).toBe(true)

    const loaded = await loadMarkdownFile(downloaded.value.localPath, 'lf', true, 2, false)
    const grid = parseCsv(loaded.markdown)
    expect(grid).toEqual([
      ['metric', 'value'],
      ['latency', '12'],
      ['qps', '450']
    ])

    const latencyRow = grid[1]
    if (!latencyRow) throw new Error('Expected latency row')
    latencyRow[1] = '9'
    grid.push(['errors', '0'])
    await writeMarkdownFile(downloaded.value.localPath, serializeCsv(grid) + '\n', {
      encoding: loaded.encoding,
      lineEnding: loaded.lineEnding,
      adjustLineEndingOnSave: loaded.adjustLineEndingOnSave
    })

    const uploaded = await mirror.upload(downloaded.value.localPath, 1)
    expect(uploaded.ok).toBe(true)

    const remoteAfter = await readRemoteFile(session.sftp, REMOTE_CSV, MAX_REMOTE_FILE_BYTES)
    expect(remoteAfter.toString('utf8')).toBe('metric,value\nlatency,9\nqps,450\nerrors,0\n')
  })
})
