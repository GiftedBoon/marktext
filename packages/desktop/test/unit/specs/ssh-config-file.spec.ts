import path from 'node:path'
import { describe, expect, it, vi } from 'vitest'
import type { SshServerConfig, SshServerInput } from '@shared/types/ssh'
import {
  expandPathTokens,
  matchesPatternList,
  parseJumpSpec,
  parseSshConfig,
  proxyCommandJump,
  resolveHostConfig,
  tokenizeLine,
  type ConfigFileSystem
} from '../../../src/main/ssh/sshConfig'
import {
  findExistingServer,
  importConfigHost,
  listConfigHosts,
  planConfigHost,
  type ConfigReaderEnvironment
} from '../../../src/main/ssh/configImport'
import { ok } from '../../../src/main/ssh/validation'

const HOME = path.resolve('/home/alice')
const SSH_DIR = path.join(HOME, '.ssh')
const SYSTEM_CONFIG = path.resolve('/etc/ssh/ssh_config')

const memoryFs = (files: Record<string, string>): ConfigFileSystem => ({
  readFile: async(filePath) => files[filePath] ?? null,
  glob: async(pattern) => {
    const matcher = new RegExp(
      `^${pattern.replace(/[.+^${}()|[\]\\]/g, '\\$&').replace(/\*/g, '[^/\\\\]*').replace(/\?/g, '.')}$`
    )
    return Object.keys(files).filter((file) => matcher.test(file)).sort()
  }
})

const environment = (overrides: Partial<ConfigReaderEnvironment> = {}): ConfigReaderEnvironment => ({
  homeDirectory: HOME,
  localUser: 'alice',
  env: {},
  systemConfigPath: SYSTEM_CONFIG,
  hasDefaultAgent: false,
  fileExists: async() => false,
  ...overrides
})

const parse = (userConfig: string, extra: Record<string, string> = {}, env = environment()) =>
  parseSshConfig(memoryFs({ [path.join(SSH_DIR, 'config')]: userConfig, ...extra }), env, env.systemConfigPath)

describe('ssh_config tokenizing and matching', () => {
  it('splits keyword and arguments, honoring =, quotes and comments', () => {
    expect(tokenizeLine('  HostName example.com  ')).toEqual(['HostName', 'example.com'])
    expect(tokenizeLine('Port=2222')).toEqual(['Port', '2222'])
    expect(tokenizeLine('IdentityFile "~/.ssh/my key"')).toEqual(['IdentityFile', '~/.ssh/my key'])
    expect(tokenizeLine('# a comment')).toEqual([])
    expect(tokenizeLine('User bob # trailing')).toEqual(['User', 'bob'])
  })

  it('matches host pattern lists like OpenSSH, with negation vetoing', () => {
    expect(matchesPatternList('web1.prod', ['*.prod'])).toBe(true)
    expect(matchesPatternList('Web1.PROD', ['web?.prod'])).toBe(true)
    expect(matchesPatternList('bastion.prod', ['*.prod', '!bastion.*'])).toBe(false)
    expect(matchesPatternList('dev', ['*.prod'])).toBe(false)
  })
})

describe('ssh_config resolution', () => {
  it('uses the first value obtained, so specific hosts must come before wildcards', async() => {
    const config = await parse(`
Host prod
  HostName 10.0.0.5
  User deploy

Host *
  User fallback
  Port 2200
`)
    expect(resolveHostConfig(config, 'prod')).toMatchObject({ hostName: '10.0.0.5', user: 'deploy', port: 2200 })
    expect(resolveHostConfig(config, 'other')).toMatchObject({ hostName: 'other', user: 'fallback', port: 2200 })
  })

  it('accumulates IdentityFile values from every matching block', async() => {
    const config = await parse('Host prod\n  IdentityFile ~/.ssh/prod\nHost *\n  IdentityFile ~/.ssh/id_ed25519\n')
    expect(resolveHostConfig(config, 'prod').identityFiles).toEqual(['~/.ssh/prod', '~/.ssh/id_ed25519'])
  })

  it('expands %h in HostName and lists only the first concrete alias of each Host line', async() => {
    const config = await parse('Host db db-short\n  HostName %h.internal.example\nHost *.example !skip\n  User x\n')
    expect(config.aliases).toEqual(['db'])
    expect(resolveHostConfig(config, 'db').hostName).toBe('db.internal.example')
  })

  it('follows Include relative to ~/.ssh, with globs, inheriting the enclosing Host', async() => {
    const config = await parse('Include config.d/*\nHost wrapped\n  Include extra\n', {
      [path.join(SSH_DIR, 'config.d', 'a')]: 'Host from-a\n  HostName a.example\n',
      [path.join(SSH_DIR, 'config.d', 'b')]: 'Host from-b\n  HostName b.example\n',
      [path.join(SSH_DIR, 'extra')]: 'Port 2022\n'
    })
    expect(config.aliases).toEqual(['from-a', 'from-b', 'wrapped'])
    expect(resolveHostConfig(config, 'from-b').hostName).toBe('b.example')
    expect(resolveHostConfig(config, 'wrapped').port).toBe(2022)
    expect(resolveHostConfig(config, 'from-a').port).toBeNull()
  })

  it('stops at the Include depth limit instead of recursing forever', async() => {
    const config = await parse('Include config\nHost loop\n')
    expect(config.aliases).toEqual(['loop'])
  })

  it('applies Match all, ignores other Match blocks, and gives system config lower precedence', async() => {
    const config = await parse(
      'Match exec "true"\n  User from-exec\nMatch all\n  Port 2300\n',
      { [SYSTEM_CONFIG]: 'Host *\n  User from-system\n  Port 22\nHost system-only\n' }
    )
    expect(resolveHostConfig(config, 'any')).toMatchObject({ user: 'from-system', port: 2300 })
    expect(config.aliases).toEqual([])
  })

  it('expands ~, % tokens and ${VAR} in paths', () => {
    const tokens = { alias: 'prod', hostName: 'prod.example', port: 22, remoteUser: 'deploy' }
    const env = environment({ env: { KEYS: '/keys' } })
    expect(expandPathTokens('~/.ssh/%r@%h', tokens, env)).toBe(path.join(HOME, '.ssh/deploy@prod.example'))
    expect(expandPathTokens('${KEYS}/%n_%u_%p%%', tokens, env)).toBe('/keys/prod_alice_22%')
    expect(expandPathTokens('%d/x', tokens, env)).toBe(`${HOME}/x`)
  })
})

describe('ProxyJump and ProxyCommand', () => {
  it.each([
    ['bastion', { host: 'bastion', user: null, port: null }],
    ['ops@bastion:2222', { host: 'bastion', user: 'ops', port: 2222 }],
    ['ssh://ops@bastion:2222', { host: 'bastion', user: 'ops', port: 2222 }],
    ['[fe80::1]:22', { host: 'fe80::1', user: null, port: 22 }]
  ])('parses %j', (value, expected) => {
    expect(parseJumpSpec(value)).toEqual(expected)
  })

  it('rejects malformed jump specs', () => {
    expect(parseJumpSpec('@bastion')).toBeNull()
    expect(parseJumpSpec('a:b:c')).toBeNull()
  })

  it('treats `ssh -W %h:%p host` as a jump host and nothing else', () => {
    expect(proxyCommandJump('ssh -W %h:%p bastion')).toBe('bastion')
    expect(proxyCommandJump('/usr/bin/ssh bastion -W %h:%p')).toBe('bastion')
    expect(proxyCommandJump('ssh -q -W %h:%p bastion')).toBeNull()
    expect(proxyCommandJump('cloudflared access ssh --hostname %h')).toBeNull()
  })
})

describe('planning config hosts', () => {
  const keys = new Set([path.join(SSH_DIR, 'prod_key'), path.join(SSH_DIR, 'id_ed25519')])
  const withKeys = (overrides: Partial<ConfigReaderEnvironment> = {}) =>
    environment({ fileExists: async(filePath) => keys.has(filePath), ...overrides })

  it('chains ProxyJump hops, resolving each alias through the config', async() => {
    const env = withKeys()
    const config = await parse(
      `
Host app
  HostName 10.1.0.7
  ProxyJump inner,ops@outer:2222
Host inner
  HostName inner.example
Host outer
  HostName outer.example
  IdentityFile ~/.ssh/prod_key
  ProxyJump ignored-for-later-hops
`,
      {},
      env
    )
    const plan = await planConfigHost(config, env, 'app')
    expect(plan).toMatchObject({ alias: 'app', host: '10.1.0.7', port: 22, username: 'alice' })
    expect(plan.jump).toMatchObject({ alias: 'outer', host: 'outer.example', port: 2222, username: 'ops' })
    expect(plan.jump?.authMethod).toBe('privateKey')
    expect(plan.jump?.privateKeyPath).toBe(path.join(SSH_DIR, 'prod_key'))
    // Later ProxyJump elements are reached through the earlier ones, as `ssh -J a,b` does.
    expect(plan.jump?.jump).toMatchObject({ alias: 'inner', host: 'inner.example' })
    expect(plan.jump?.jump?.jump).toBeNull()
  })

  it('maps auth like OpenSSH: explicit key, IdentityAgent, default key, agent, then password', async() => {
    const config = await parse(`
Host explicit
  IdentityFile ~/.ssh/prod_key
Host onepassword
  IdentityAgent "~/Library/1Password/agent.sock"
Host forced-password
  PreferredAuthentications password,publickey
Host plain
`)
    const plan = (alias: string, env: ConfigReaderEnvironment) => planConfigHost(config, env, alias)
    expect(await plan('explicit', withKeys())).toMatchObject({ authMethod: 'privateKey', privateKeyPath: path.join(SSH_DIR, 'prod_key') })
    expect(await plan('onepassword', withKeys())).toMatchObject({
      authMethod: 'agent',
      agentSocketPath: path.join(HOME, 'Library/1Password/agent.sock')
    })
    expect(await plan('forced-password', withKeys())).toMatchObject({ authMethod: 'password' })
    expect(await plan('plain', withKeys())).toMatchObject({ authMethod: 'privateKey', privateKeyPath: path.join(SSH_DIR, 'id_ed25519') })
    expect(await plan('plain', environment({ hasDefaultAgent: true }))).toMatchObject({ authMethod: 'agent', agentSocketPath: '' })
    expect(await plan('plain', environment())).toMatchObject({ authMethod: 'password' })
  })

  it('reports hosts MarkText cannot reproduce instead of guessing', async() => {
    const config = await parse(`
Host tunnel
  ProxyCommand cloudflared access ssh --hostname %h
Host loop-a
  ProxyJump loop-b
Host loop-b
  ProxyJump loop-a
Host via-command
  ProxyCommand ssh -W %h:%p tunnel-free
Host tunnel-free
`)
    const hosts = await listConfigHosts(config, environment(), [])
    const byAlias = Object.fromEntries(hosts.map((host) => [host.alias, host]))
    expect(byAlias.tunnel.unsupportedReason).toMatch(/ProxyCommand/)
    expect(byAlias['loop-a'].unsupportedReason).toMatch(/loop/)
    expect(byAlias['via-command']).toMatchObject({ unsupportedReason: null, jumpChain: ['tunnel-free'] })
  })
})

describe('importing config hosts', () => {
  const memoryStore = (initial: SshServerConfig[] = []) => {
    let servers = [...initial]
    let next = 0
    return {
      deps: {
        servers: async() => servers,
        saveServer: vi.fn(async(input: SshServerInput) => {
          const server: SshServerConfig = { ...input, id: `id-${++next}` }
          servers = [...servers, server]
          return ok(server)
        })
      },
      list: () => servers
    }
  }

  const CONFIG = `
Host app
  HostName app.internal
  User deploy
  ProxyJump bastion
Host bastion
  HostName bastion.example
  PreferredAuthentications password
`

  it('creates the jump host first and links the target to it', async() => {
    const env = environment()
    const config = await parse(CONFIG, {}, env)
    const store = memoryStore()

    const result = await importConfigHost(config, env, 'app', store.deps)

    expect(result).toEqual({ ok: true, value: { serverId: 'id-2', createdNames: ['bastion', 'app'] } })
    expect(store.list()).toMatchObject([
      { id: 'id-1', name: 'bastion', host: 'bastion.example', authMethod: 'password', jumpServerId: null },
      { id: 'id-2', name: 'app', host: 'app.internal', username: 'deploy', jumpServerId: 'id-1' }
    ])
  })

  it('reuses servers that already connect the same way and reports them as added', async() => {
    const env = environment()
    const config = await parse(CONFIG, {}, env)
    const store = memoryStore()
    await importConfigHost(config, env, 'app', store.deps)

    const again = await importConfigHost(config, env, 'app', store.deps)

    expect(again).toEqual({ ok: true, value: { serverId: 'id-2', createdNames: [] } })
    expect(store.deps.saveServer).toHaveBeenCalledTimes(2)
    const hosts = await listConfigHosts(config, env, store.list())
    expect(hosts.map((host) => [host.alias, host.existingServerId])).toEqual([
      ['app', 'id-2'],
      ['bastion', 'id-1']
    ])
  })

  it('does not treat a direct server as the same as one reached through a jump host', async() => {
    const env = environment()
    const config = await parse(CONFIG, {}, env)
    const plan = await planConfigHost(config, env, 'app')
    const direct: SshServerConfig = {
      id: 'manual',
      name: 'manual',
      host: 'app.internal',
      port: 22,
      username: 'deploy',
      authMethod: 'password',
      privateKeyPath: '',
      agentSocketPath: '',
      defaultDirectory: '',
      jumpServerId: null
    }
    expect(findExistingServer(plan, [direct])).toBeNull()
  })

  it('refuses aliases that are not in the config', async() => {
    const env = environment()
    const config = await parse(CONFIG, {}, env)
    expect(await importConfigHost(config, env, 'nope', memoryStore().deps)).toMatchObject({
      ok: false,
      error: { code: 'not-found' }
    })
  })
})
