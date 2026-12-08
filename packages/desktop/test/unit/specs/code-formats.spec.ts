// @vitest-environment node
import { mkdtemp, rm } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  getDocumentKind,
  hasCodeExtension,
  hasSupportedDocumentExtension
} from 'common/filesystem/documentExtensions'
import { resolveCodeLanguage } from '@/codeMirror/fileMode'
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

const { loadMarkdownFile, writeMarkdownFile } = await import('../../../src/main/filesystem/markdown')
const { MirrorSync, MAX_REMOTE_FILE_BYTES } = await import('../../../src/main/ssh/mirrorSync')

describe('code and config document recognition', () => {
  it('recognizes common code, config, and extensionless developer files', () => {
    const codeSamples = [
      'settings.cfg',
      'app.CFG',
      'train.py',
      'config.ini',
      'nginx.conf',
      'docker-compose.yml',
      'pyproject.toml',
      'package.json',
      '.env',
      'deploy.sh',
      'index.ts',
      'main.go',
      'lib.rs',
      'schema.sql',
      '/etc/app/Dockerfile',
      '/srv/project/Makefile'
    ]

    for (const file of codeSamples) {
      expect(hasCodeExtension(file), file).toBe(true)
      expect(hasSupportedDocumentExtension(file), file).toBe(true)
      expect(getDocumentKind(file), file).toBe('code')
    }
  })

  it('keeps markdown, csv, and unsupported binary files classified properly', () => {
    expect(getDocumentKind('README.md')).toBe('markdown')
    expect(getDocumentKind('notes.txt')).toBe('markdown')
    expect(getDocumentKind('Untitled-1')).toBe('markdown')
    expect(getDocumentKind('report.csv')).toBe('csv')

    for (const binary of ['image.png', 'archive.zip', 'document.pdf', 'icon.svg']) {
      expect(hasCodeExtension(binary), binary).toBe(false)
      expect(hasSupportedDocumentExtension(binary), binary).toBe(false)
    }
  })

  it('resolves CodeMirror syntax modes for .cfg, .py, and other common formats', () => {
    expect(resolveCodeLanguage('app.cfg')).toEqual({
      label: 'Config (.cfg)',
      mode: 'properties',
      mime: 'text/x-properties'
    })
    expect(resolveCodeLanguage('script.py')).toEqual({
      label: 'Python',
      mode: 'python',
      mime: 'text/x-python'
    })
    expect(resolveCodeLanguage('config.yaml')).toEqual({
      label: 'YAML',
      mode: 'yaml',
      mime: 'text/x-yaml'
    })
    expect(resolveCodeLanguage('pyproject.toml')).toEqual({
      label: 'TOML',
      mode: 'toml',
      mime: 'text/x-toml'
    })
    expect(resolveCodeLanguage('data.json')).toEqual({
      label: 'JSON',
      mode: 'javascript',
      mime: 'application/json'
    })
    expect(resolveCodeLanguage('/repo/Dockerfile')).toEqual({
      label: 'Dockerfile',
      mode: 'dockerfile',
      mime: 'text/x-dockerfile'
    })
    expect(resolveCodeLanguage('server.log')).toEqual({
      label: 'Log',
      mode: null,
      mime: null
    })
  })
})

describe('remote SSH editing for .cfg and .py files', () => {
  let server: TestServer
  let fs: MemoryFs
  let session: SshSession
  let mirrorDir: string

  const REMOTE_CFG = '/home/alice/notes/app.cfg'
  const REMOTE_PY = '/home/alice/notes/worker.py'

  beforeAll(async() => {
    fs = new MemoryFs()
    fs.put(REMOTE_CFG, '[server]\n# listen port\nport = 8080\n')
    fs.put(REMOTE_PY, '#!/usr/bin/env python3\ndef greet(name: str) -> str:\n    return f"hi {name}"\n')
    server = await startServer({ fs })
    const serverConfig: SshServerConfig = {
      id: 'code-server',
      name: 'Code Server',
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
    mirrorDir = await mkdtemp(path.join(os.tmpdir(), 'marktext-ssh-code-'))
  })

  afterEach(async() => {
    await rm(mirrorDir, { recursive: true, force: true })
  })

  it('downloads, edits, and uploads remote .cfg and .py files verbatim over SFTP', async() => {
    const entries = await listRemoteDirectory(session.sftp, '/home/alice/notes')
    const names = entries.map((entry) => entry.name)
    expect(names).toContain('app.cfg')
    expect(names).toContain('worker.py')

    const mirror = new MirrorSync(mirrorDir, {
      getSession: async(id) => (id === 'code-server' ? session : undefined),
      confirmOverwrite: async() => true
    })

    for (const [remotePath, updatedText] of [
      [REMOTE_CFG, '[server]\n# listen port\nport = 9090\ndebug = true\n'],
      [REMOTE_PY, '#!/usr/bin/env python3\ndef greet(name: str) -> str:\n    return f"hello {name}"\n']
    ] as const) {
      const downloaded = await mirror.download('code-server', remotePath)
      expect(downloaded.ok).toBe(true)
      if (!downloaded.ok) continue

      expect(hasCodeExtension(downloaded.value.localPath)).toBe(true)
      const loaded = await loadMarkdownFile(downloaded.value.localPath, 'lf', true, 2, false)
      await writeMarkdownFile(downloaded.value.localPath, updatedText, {
        encoding: loaded.encoding,
        lineEnding: loaded.lineEnding,
        adjustLineEndingOnSave: loaded.adjustLineEndingOnSave
      })

      const uploaded = await mirror.upload(downloaded.value.localPath, 1)
      expect(uploaded.ok).toBe(true)

      const remoteAfter = await readRemoteFile(session.sftp, remotePath, MAX_REMOTE_FILE_BYTES)
      expect(remoteAfter.toString('utf8')).toBe(updatedText)
    }
  })
})
