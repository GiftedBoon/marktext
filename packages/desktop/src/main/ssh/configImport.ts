import { readFile, readdir, stat } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import type {
  SshAuthMethod,
  SshConfigHost,
  SshResult,
  SshServerConfig,
  SshServerInput
} from '@shared/types/ssh'
import {
  expandPathTokens,
  parseJumpSpec,
  parseSshConfig,
  proxyCommandJump,
  resolveHostConfig,
  type ConfigEnvironment,
  type ConfigFileSystem,
  type ParsedSshConfig
} from './sshConfig'
import { fail, ok } from './validation'

const DEFAULT_SSH_PORT = 22
// Jump chains in real configurations are short; this only stops alias loops.
const MAX_JUMP_DEPTH = 8
// OpenSSH's default identities, minus FIDO (`_sk`) keys that ssh2 cannot use.
const DEFAULT_IDENTITY_FILES = ['id_ed25519', 'id_ecdsa', 'id_rsa']
const PASSWORD_METHODS = new Set(['password', 'keyboard-interactive'])
const AGENT_FROM_ENVIRONMENT = 'SSH_AUTH_SOCK'

/** How one hop of a config host is reached, before it becomes a configured server. */
export interface HopPlan {
  alias: string
  host: string
  port: number
  username: string
  authMethod: SshAuthMethod
  privateKeyPath: string
  agentSocketPath: string
  jump: HopPlan | null
}

export interface ImportDeps {
  servers(): Promise<readonly SshServerConfig[]>
  saveServer(input: SshServerInput): Promise<SshResult<SshServerConfig>>
}

export interface ConfigReaderEnvironment extends ConfigEnvironment {
  systemConfigPath: string | null
  // Whether an agent can be reached without an explicit IdentityAgent.
  hasDefaultAgent: boolean
  fileExists(filePath: string): Promise<boolean>
}

class UnsupportedHostError extends Error {}

const globSegment = (segment: string): RegExp =>
  new RegExp(`^${segment.replace(/[.+^${}()|[\]\\]/g, '\\$&').replace(/\*/g, '.*').replace(/\?/g, '.')}$`)

const expandGlob = async(pattern: string): Promise<string[]> => {
  const { root } = path.parse(pattern)
  let candidates = [root]
  for (const segment of pattern.slice(root.length).split(path.sep).filter(Boolean)) {
    if (!/[*?]/.test(segment)) {
      candidates = candidates.map((candidate) => path.join(candidate, segment))
      continue
    }
    const matcher = globSegment(segment)
    const expanded = await Promise.all(
      candidates.map(async(directory) => {
        const names = await readdir(directory).catch(() => [] as string[])
        return names.filter((name) => matcher.test(name) && !name.startsWith('.')).map((name) => path.join(directory, name))
      })
    )
    candidates = expanded.flat()
  }
  const files = await Promise.all(
    candidates.map(async(candidate) => ((await stat(candidate).catch(() => null))?.isFile() ? candidate : null))
  )
  return files.filter((file): file is string => file !== null).sort()
}

export const nodeConfigFileSystem: ConfigFileSystem = {
  readFile: (filePath) => readFile(filePath, 'utf8').catch(() => null),
  glob: expandGlob
}

const localUser = (): string => {
  try {
    return os.userInfo().username
  } catch {
    return process.env.USER ?? process.env.USERNAME ?? ''
  }
}

export const nodeReaderEnvironment = (): ConfigReaderEnvironment => ({
  homeDirectory: os.homedir(),
  localUser: localUser(),
  env: process.env,
  systemConfigPath: process.platform === 'win32' ? null : '/etc/ssh/ssh_config',
  hasDefaultAgent: process.platform === 'win32' || !!process.env.SSH_AUTH_SOCK,
  fileExists: async(filePath) => (await stat(filePath).catch(() => null))?.isFile() ?? false
})

export const readSshConfig = (
  fs: ConfigFileSystem,
  environment: ConfigReaderEnvironment
): Promise<ParsedSshConfig> => parseSshConfig(fs, environment, environment.systemConfigPath)

interface HopOverrides {
  user: string | null
  port: number | null
}

const NO_OVERRIDES: HopOverrides = { user: null, port: null }

/** Chooses the auth method OpenSSH would end up using for this hop. */
const planAuth = async(
  resolved: ReturnType<typeof resolveHostConfig>,
  tokens: Parameters<typeof expandPathTokens>[1],
  environment: ConfigReaderEnvironment
): Promise<Pick<HopPlan, 'authMethod' | 'privateKeyPath' | 'agentSocketPath'>> => {
  const expand = (value: string): string => expandPathTokens(value, tokens, environment)
  const agentValue = resolved.identityAgent
  const isAgentDisabled = agentValue?.toLowerCase() === 'none'
  const agentSocketPath = agentValue && !isAgentDisabled && agentValue !== AGENT_FROM_ENVIRONMENT ? expand(agentValue) : ''
  if (PASSWORD_METHODS.has(resolved.preferredAuthentications[0] ?? ''))
    return { authMethod: 'password', privateKeyPath: '', agentSocketPath }

  for (const identityFile of resolved.identityFiles) {
    const keyPath = expand(identityFile)
    if (await environment.fileExists(keyPath)) return { authMethod: 'privateKey', privateKeyPath: keyPath, agentSocketPath }
  }
  if (agentSocketPath) return { authMethod: 'agent', privateKeyPath: '', agentSocketPath }
  for (const name of DEFAULT_IDENTITY_FILES) {
    const keyPath = path.join(environment.homeDirectory, '.ssh', name)
    if (await environment.fileExists(keyPath)) return { authMethod: 'privateKey', privateKeyPath: keyPath, agentSocketPath }
  }
  const canUseAgent = !isAgentDisabled && environment.hasDefaultAgent
  return { authMethod: canUseAgent ? 'agent' : 'password', privateKeyPath: '', agentSocketPath }
}

const jumpValueFor = (resolved: ReturnType<typeof resolveHostConfig>): string | null => {
  if (resolved.proxyJump) return resolved.proxyJump.toLowerCase() === 'none' ? null : resolved.proxyJump
  if (!resolved.proxyCommand || resolved.proxyCommand.toLowerCase() === 'none') return null
  const jump = proxyCommandJump(resolved.proxyCommand)
  if (!jump) throw new UnsupportedHostError(`ProxyCommand "${resolved.proxyCommand}" is not supported`)
  return jump
}

/**
 * Builds the hop chain OpenSSH would use. The first ProxyJump element uses its own
 * configuration; each later element is reached through the previous one, as with `ssh -J`.
 */
const planHop = async(
  config: ParsedSshConfig,
  environment: ConfigReaderEnvironment,
  alias: string,
  overrides: HopOverrides,
  jumpOverride: HopPlan | null | undefined,
  depth: number
): Promise<HopPlan> => {
  if (depth > MAX_JUMP_DEPTH) throw new UnsupportedHostError('ProxyJump hosts form a loop')
  const resolved = resolveHostConfig(config, alias)
  const port = overrides.port ?? resolved.port ?? DEFAULT_SSH_PORT
  const username = overrides.user ?? resolved.user ?? environment.localUser
  const tokens = { alias, hostName: resolved.hostName, port, remoteUser: username }
  const auth = await planAuth(resolved, tokens, environment)

  let jump: HopPlan | null = null
  if (jumpOverride !== undefined) {
    jump = jumpOverride
  } else {
    const jumpValue = jumpValueFor(resolved)
    for (const [index, element] of (jumpValue ? jumpValue.split(',') : []).entries()) {
      const spec = parseJumpSpec(element.trim())
      if (!spec) throw new UnsupportedHostError(`ProxyJump "${element}" is not a valid host`)
      jump = await planHop(config, environment, spec.host, spec, index === 0 ? undefined : jump, depth + 1)
    }
  }
  return { alias, host: resolved.hostName, port, username, ...auth, jump }
}

const jumpChainOf = (plan: HopPlan): string[] => {
  const chain: string[] = []
  for (let hop = plan.jump; hop; hop = hop.jump) chain.unshift(hop.alias)
  return chain
}

const sameConnection = (server: SshServerConfig, plan: HopPlan, jumpServerId: string | null): boolean =>
  server.host.toLowerCase() === plan.host.toLowerCase() &&
  server.port === plan.port &&
  server.username === plan.username &&
  server.jumpServerId === jumpServerId

/** The configured server that already connects like this plan, if every hop exists. */
export const findExistingServer = (plan: HopPlan, servers: readonly SshServerConfig[]): string | null => {
  const jumpServerId = plan.jump ? findExistingServer(plan.jump, servers) : null
  if (plan.jump && jumpServerId === null) return null
  return servers.find((server) => sameConnection(server, plan, jumpServerId))?.id ?? null
}

export const planConfigHost = (
  config: ParsedSshConfig,
  environment: ConfigReaderEnvironment,
  alias: string
): Promise<HopPlan> => planHop(config, environment, alias, NO_OVERRIDES, undefined, 0)

/** Lists every concrete Host alias, including those MarkText cannot connect to and why. */
export const listConfigHosts = async(
  config: ParsedSshConfig,
  environment: ConfigReaderEnvironment,
  servers: readonly SshServerConfig[]
): Promise<SshConfigHost[]> =>
  Promise.all(
    config.aliases.map(async(alias): Promise<SshConfigHost> => {
      try {
        const plan = await planConfigHost(config, environment, alias)
        return {
          alias,
          host: plan.host,
          port: plan.port,
          username: plan.username,
          authMethod: plan.authMethod,
          privateKeyPath: plan.privateKeyPath,
          agentSocketPath: plan.agentSocketPath,
          jumpChain: jumpChainOf(plan),
          unsupportedReason: null,
          existingServerId: findExistingServer(plan, servers)
        }
      } catch (error) {
        if (!(error instanceof UnsupportedHostError)) throw error
        const resolved = resolveHostConfig(config, alias)
        return {
          alias,
          host: resolved.hostName,
          port: resolved.port ?? DEFAULT_SSH_PORT,
          username: resolved.user ?? environment.localUser,
          authMethod: 'password',
          privateKeyPath: '',
          agentSocketPath: '',
          jumpChain: [],
          unsupportedReason: error.message,
          existingServerId: null
        }
      }
    })
  )

/** Creates servers for a plan, jump hosts first, reusing any server that already matches. */
export const importPlan = async(
  plan: HopPlan,
  deps: ImportDeps,
  createdNames: string[] = []
): Promise<SshResult<{ serverId: string; createdNames: string[] }>> => {
  let jumpServerId: string | null = null
  let names = createdNames
  if (plan.jump) {
    const jumpResult = await importPlan(plan.jump, deps, createdNames)
    if (!jumpResult.ok) return jumpResult
    jumpServerId = jumpResult.value.serverId
    names = jumpResult.value.createdNames
  }
  const existing = (await deps.servers()).find((server) => sameConnection(server, plan, jumpServerId))
  if (existing) return ok({ serverId: existing.id, createdNames: names })
  const saved = await deps.saveServer({
    id: '',
    name: plan.alias,
    host: plan.host,
    port: plan.port,
    username: plan.username,
    authMethod: plan.authMethod,
    privateKeyPath: plan.privateKeyPath,
    agentSocketPath: plan.agentSocketPath,
    defaultDirectory: '',
    jumpServerId
  })
  if (!saved.ok) return saved
  return ok({ serverId: saved.value.id, createdNames: [...names, plan.alias] })
}

/** Resolves an alias and imports it; unsupported hosts become a readable error. */
export const importConfigHost = async(
  config: ParsedSshConfig,
  environment: ConfigReaderEnvironment,
  alias: string,
  deps: ImportDeps
): Promise<SshResult<{ serverId: string; createdNames: string[] }>> => {
  if (!config.aliases.includes(alias)) return fail('not-found', `"${alias}" is not a Host in ~/.ssh/config.`)
  try {
    return await importPlan(await planConfigHost(config, environment, alias), deps)
  } catch (error) {
    if (error instanceof UnsupportedHostError) return fail('invalid-input', `${alias}: ${error.message}`)
    throw error
  }
}
