import { expect, test } from '@playwright/test'
import type { ElectronApplication, Page } from 'playwright'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { exitSourceMode, launchElectron, sendIpcToRenderer, setSourceMarkdown } from './helpers'
import { MemoryFs, SSH_TEST_PASSWORD, startSshTestServer, type TestServer } from './sshTestServer'

const REMOTE_FILE = '/home/alice/notes/todo.md'
const EDITED_MARKDOWN = '# Todo\n\n- ship the SSH panel\n'

const knownHostKey = (port: number): string => `[127.0.0.1]:${port}`

const answerPasswordPrompt = async(page: Page, serverName: string): Promise<void> => {
  const box = page.locator('.el-message-box', { hasText: serverName })
  await expect(box).toBeVisible({ timeout: 15000 })
  await box.locator('input').fill(SSH_TEST_PASSWORD)
  await box.getByRole('button', { name: 'Connect' }).click()
  await expect(box).toBeHidden()
}

test.describe('SSH remote files through a jump host', () => {
  let bastion: TestServer
  let target: TestServer
  let remoteFs: MemoryFs
  let userDataDir: string
  let app: ElectronApplication
  let page: Page

  test.beforeAll(async() => {
    remoteFs = new MemoryFs()
    bastion = await startSshTestServer({ allowTunnels: true })
    target = await startSshTestServer({ fs: remoteFs })
    userDataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'marktext-ssh-e2e-'))
    const server = { host: '127.0.0.1', username: 'alice', authMethod: 'password', privateKeyPath: '', agentSocketPath: '' }
    const settings = {
      version: 1,
      servers: [
        { ...server, id: 'bastion', name: 'Bastion', port: bastion.port, defaultDirectory: '', jumpServerId: null },
        { ...server, id: 'docs', name: 'Docs server', port: target.port, defaultDirectory: '~/notes', jumpServerId: 'bastion' }
      ],
      bookmarks: [],
      // Pre-trusted so the native host key dialog, which Playwright cannot drive, stays closed.
      knownHosts: {
        [knownHostKey(bastion.port)]: bastion.fingerprint,
        [knownHostKey(target.port)]: target.fingerprint
      }
    }
    ;({ app, page } = await launchElectron([], {
      userDataDir,
      windowLayout: { showSideBar: true },
      preferences: { language: 'en' },
      userDataFiles: { 'ssh-remotes.json': JSON.stringify(settings) }
    }))
  })

  test.afterAll(async() => {
    if (app) await app.close()
    await Promise.all([bastion?.close(), target?.close()])
    fs.rmSync(userDataDir, { recursive: true, force: true })
  })

  test('connects via the jump host and opens the default directory', async() => {
    await page.locator('.remote-button').click()
    await expect(page.locator('.side-bar-remote')).toBeVisible()

    await page.locator('.server-select').click()
    await page.locator('.el-select-dropdown__item', { hasText: 'Docs server' }).click()
    await page.locator('.server-bar').getByRole('button', { name: 'Connect' }).click()

    // Credentials are resolved outermost hop first.
    await answerPasswordPrompt(page, 'Bastion')
    await answerPasswordPrompt(page, 'Docs server')

    await expect(page.locator('.path-input')).toHaveValue('/home/alice/notes')
    await expect(page.locator('.remote-node', { hasText: 'todo.md' })).toBeVisible()
  })

  test('opens a remote file, and saving uploads it to the server', async() => {
    await page.locator('.remote-node', { hasText: 'todo.md' }).click()
    await expect(page.locator('.editor-component h1', { hasText: 'Todo' })).toBeVisible({ timeout: 15000 })

    await setSourceMarkdown(page, app, EDITED_MARKDOWN)
    await exitSourceMode(page, app)
    await sendIpcToRenderer(app, 'mt::editor-ask-file-save')

    await expect.poll(() => remoteFs.files.get(REMOTE_FILE)?.data.toString(), { timeout: 15000 }).toBe(EDITED_MARKDOWN)
  })

  test('bookmarks a directory and jumps back to it with one click', async() => {
    await page.locator('.path-bar button[aria-label="Bookmark this folder"]').click()
    const prompt = page.locator('.el-message-box', { hasText: 'Bookmark name' })
    await prompt.locator('input').fill('Team notes')
    await prompt.getByRole('button', { name: 'Save' }).click()
    const tag = page.locator('.bookmark-tag', { hasText: 'Team notes' })
    await expect(tag).toBeVisible()

    await page.locator('.path-bar button[aria-label="Parent directory"]').click()
    await expect(page.locator('.path-input')).toHaveValue('/home/alice')

    await tag.click()
    await expect(page.locator('.path-input')).toHaveValue('/home/alice/notes')

    const saved = fs.readFileSync(path.join(userDataDir, 'ssh-remotes.json'), 'utf8')
    expect(JSON.parse(saved).bookmarks).toEqual([
      expect.objectContaining({ label: 'Team notes', serverId: 'docs', path: '/home/alice/notes' })
    ])
    expect(saved).not.toContain(SSH_TEST_PASSWORD)
  })
})

test.describe('SSH hosts imported from ~/.ssh/config', () => {
  let bastion: TestServer
  let target: TestServer
  let homeDir: string
  let userDataDir: string
  let app: ElectronApplication
  let page: Page

  test.beforeAll(async() => {
    bastion = await startSshTestServer({ allowTunnels: true })
    target = await startSshTestServer({ fs: new MemoryFs() })
    homeDir = fs.mkdtempSync(path.join(os.tmpdir(), 'marktext-ssh-home-'))
    userDataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'marktext-ssh-config-e2e-'))
    fs.mkdirSync(path.join(homeDir, '.ssh'))
    fs.writeFileSync(
      path.join(homeDir, '.ssh', 'config'),
      [
        'Host docs',
        '  HostName 127.0.0.1',
        `  Port ${target.port}`,
        '  ProxyJump jump',
        'Host jump',
        '  HostName 127.0.0.1',
        `  Port ${bastion.port}`,
        'Host *',
        '  User alice',
        '  PreferredAuthentications password'
      ].join('\n')
    )
    const settings = {
      version: 1,
      servers: [],
      bookmarks: [],
      knownHosts: {
        [knownHostKey(bastion.port)]: bastion.fingerprint,
        [knownHostKey(target.port)]: target.fingerprint
      }
    }
    ;({ app, page } = await launchElectron([], {
      userDataDir,
      windowLayout: { showSideBar: true },
      preferences: { language: 'en' },
      env: { HOME: homeDir, SSH_AUTH_SOCK: '' },
      userDataFiles: { 'ssh-remotes.json': JSON.stringify(settings) }
    }))
  })

  test.afterAll(async() => {
    if (app) await app.close()
    await Promise.all([bastion?.close(), target?.close()])
    fs.rmSync(userDataDir, { recursive: true, force: true })
    fs.rmSync(homeDir, { recursive: true, force: true })
  })

  test('picking a config host imports it with its jump host and connects', async() => {
    await page.locator('.remote-button').click()
    await page.locator('.server-select').click()
    const option = page.locator('.config-host-option', { hasText: 'docs' })
    await expect(option).toContainText('alice@127.0.0.1')
    await expect(option).toContainText('via jump')
    await option.click()

    await answerPasswordPrompt(page, 'jump')
    await answerPasswordPrompt(page, 'docs')
    await expect(page.locator('.path-input')).toHaveValue('/home/alice')

    const saved = JSON.parse(fs.readFileSync(path.join(userDataDir, 'ssh-remotes.json'), 'utf8'))
    const byName = Object.fromEntries(saved.servers.map((server: { name: string }) => [server.name, server]))
    expect(byName.jump).toMatchObject({ port: bastion.port, authMethod: 'password', jumpServerId: null })
    expect(byName.docs).toMatchObject({ port: target.port, username: 'alice', jumpServerId: byName.jump.id })
  })

  test('the import list marks hosts that were already added', async() => {
    await page.locator('.side-bar-remote .remote-header button[aria-label="Manage servers"]').click()
    await page.getByRole('button', { name: 'Import from SSH config…' }).click()
    const rows = page.locator('.config-host-list .server-row')
    await expect(rows).toHaveCount(2)
    const rowFor = (alias: string) => rows.filter({ has: page.locator('.server-name', { hasText: new RegExp(`^\\s*${alias}\\s*$`) }) })
    await expect(rowFor('docs')).toContainText('Added')
    await expect(rowFor('jump')).toContainText('Added')
  })
})
