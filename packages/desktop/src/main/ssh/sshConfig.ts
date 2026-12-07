import path from 'node:path'

/**
 * Reader for OpenSSH client configuration (ssh_config(5)), limited to what is needed to
 * reproduce a connection: Host/Match all blocks, Include, and the connection keywords.
 */

export interface ConfigFileSystem {
  readFile(filePath: string): Promise<string | null>
  // Matching paths for a pattern with `*`/`?` wildcards, sorted like glob(3).
  glob(pattern: string): Promise<string[]>
}

export interface ConfigEnvironment {
  homeDirectory: string
  localUser: string
  env: Readonly<Record<string, string | undefined>>
}

/** One directive with every Host pattern list that must match for it to apply. */
interface Directive {
  conditions: string[][]
  keyword: string
  args: string[]
}

export interface ParsedSshConfig {
  directives: Directive[]
  // First concrete (wildcard-free) alias of each Host line, in file order.
  aliases: string[]
}

/** Values OpenSSH would use for one host alias, before token expansion of paths. */
export interface ResolvedHostConfig {
  alias: string
  hostName: string
  port: number | null
  user: string | null
  identityFiles: string[]
  identityAgent: string | null
  proxyJump: string | null
  proxyCommand: string | null
  preferredAuthentications: string[]
}

// OpenSSH's own nesting limit for Include.
const MAX_INCLUDE_DEPTH = 16
const MAX_CONFIG_BYTES = 1024 * 1024
const ACCUMULATING_KEYWORDS = new Set(['identityfile'])
const NEVER_MATCHES = ['!*']

/** Splits a line into keyword and arguments, honoring `=` and double quotes like OpenSSH. */
export const tokenizeLine = (line: string): string[] => {
  const tokens: string[] = []
  let current = ''
  let hasToken = false
  let isQuoted = false
  for (let index = 0; index < line.length; index++) {
    const character = line[index]
    if (isQuoted) {
      if (character === '"') isQuoted = false
      else current += character
      continue
    }
    if (character === '"') {
      isQuoted = true
      hasToken = true
      continue
    }
    const isSeparator = /\s/.test(character) || (character === '=' && tokens.length === 0)
    if (isSeparator) {
      if (hasToken) tokens.push(current)
      current = ''
      hasToken = false
      continue
    }
    if (character === '#' && !hasToken) break
    current += character
    hasToken = true
  }
  if (hasToken) tokens.push(current)
  return tokens
}

const hasWildcard = (pattern: string): boolean => /[*?!]/.test(pattern)

const wildcardToRegExp = (pattern: string): RegExp => {
  const escaped = pattern.replace(/[.+^${}()|[\]\\]/g, '\\$&').replace(/\*/g, '.*').replace(/\?/g, '.')
  return new RegExp(`^${escaped}$`, 'i')
}

/** OpenSSH pattern-list semantics: any negated match vetoes, otherwise any positive match wins. */
export const matchesPatternList = (host: string, patterns: readonly string[]): boolean => {
  let isMatched = false
  for (const pattern of patterns) {
    const isNegated = pattern.startsWith('!')
    const matches = wildcardToRegExp(isNegated ? pattern.slice(1) : pattern).test(host)
    if (matches && isNegated) return false
    if (matches) isMatched = true
  }
  return isMatched
}

export const expandHome = (value: string, homeDirectory: string): string =>
  value === '~' || value.startsWith('~/') ? path.join(homeDirectory, value.slice(1)) : value

const includeTarget = (value: string, environment: ConfigEnvironment, baseDirectory: string): string => {
  const expanded = expandHome(value, environment.homeDirectory)
  return path.isAbsolute(expanded) ? expanded : path.join(baseDirectory, expanded)
}

interface ParseContext {
  fs: ConfigFileSystem
  environment: ConfigEnvironment
  // Directory relative Include paths resolve against (~/.ssh or /etc/ssh).
  baseDirectory: string
  result: ParsedSshConfig
}

const parseFile = async(
  context: ParseContext,
  filePath: string,
  inherited: string[][],
  depth: number
): Promise<void> => {
  if (depth > MAX_INCLUDE_DEPTH) return
  const content = await context.fs.readFile(filePath)
  if (content === null || content.length > MAX_CONFIG_BYTES) return
  let conditions = inherited
  for (const line of content.split(/\r?\n/)) {
    const [rawKeyword, ...args] = tokenizeLine(line)
    if (!rawKeyword) continue
    const keyword = rawKeyword.toLowerCase()
    if (keyword === 'host') {
      conditions = [...inherited, args]
      const alias = args.find((pattern) => !hasWildcard(pattern))
      if (alias && !context.result.aliases.includes(alias)) context.result.aliases.push(alias)
    } else if (keyword === 'match') {
      // Only `Match all` can be evaluated without running commands or knowing the final host.
      const isMatchAll = args.length === 1 && args[0].toLowerCase() === 'all'
      conditions = [...inherited, isMatchAll ? ['*'] : NEVER_MATCHES]
    } else if (keyword === 'include') {
      for (const value of args) {
        const matches = await context.fs.glob(includeTarget(value, context.environment, context.baseDirectory))
        for (const included of matches) await parseFile(context, included, conditions, depth + 1)
      }
    } else {
      context.result.directives.push({ conditions, keyword, args })
    }
  }
}

/** Parses the user configuration followed by the system-wide one, which has lower precedence. */
export const parseSshConfig = async(
  fs: ConfigFileSystem,
  environment: ConfigEnvironment,
  systemConfigPath: string | null
): Promise<ParsedSshConfig> => {
  const result: ParsedSshConfig = { directives: [], aliases: [] }
  const userDirectory = path.join(environment.homeDirectory, '.ssh')
  await parseFile({ fs, environment, baseDirectory: userDirectory, result }, path.join(userDirectory, 'config'), [], 0)
  if (systemConfigPath) {
    const systemContext = { fs, environment, baseDirectory: path.dirname(systemConfigPath), result }
    const aliasCount = result.aliases.length
    await parseFile(systemContext, systemConfigPath, [], 0)
    // System-wide hosts are defaults for everyone, not the user's own servers.
    result.aliases.splice(aliasCount)
  }
  return result
}

/** Applies directives in order; the first value obtained for each keyword wins. */
export const resolveHostConfig = (config: ParsedSshConfig, alias: string): ResolvedHostConfig => {
  const values = new Map<string, string[]>()
  const identityFiles: string[] = []
  for (const directive of config.directives) {
    const applies = directive.conditions.every((patterns) => matchesPatternList(alias, patterns))
    if (!applies || directive.args.length === 0) continue
    if (ACCUMULATING_KEYWORDS.has(directive.keyword)) identityFiles.push(directive.args[0])
    else if (!values.has(directive.keyword)) values.set(directive.keyword, directive.args)
  }
  const first = (keyword: string): string | null => values.get(keyword)?.[0] ?? null
  const portValue = Number(first('port'))
  return {
    alias,
    hostName: (first('hostname') ?? alias).replace(/%h/g, alias),
    port: Number.isInteger(portValue) && portValue > 0 ? portValue : null,
    user: first('user'),
    identityFiles,
    identityAgent: first('identityagent'),
    proxyJump: first('proxyjump'),
    proxyCommand: values.get('proxycommand')?.join(' ') ?? null,
    preferredAuthentications: (first('preferredauthentications') ?? '').split(',').filter(Boolean)
  }
}

export interface TokenValues {
  alias: string
  hostName: string
  port: number
  remoteUser: string
}

/** Expands `~`, `%` tokens and `${VAR}` references in IdentityFile/IdentityAgent values. */
export const expandPathTokens = (value: string, tokens: TokenValues, environment: ConfigEnvironment): string => {
  const withEnv = value.replace(/\$\{([A-Za-z_][A-Za-z0-9_]*)\}/g, (_match, name: string) => environment.env[name] ?? '')
  const withTokens = withEnv.replace(/%([%dhnpru])/g, (_match, token: string) => {
    switch (token) {
      case 'd':
        return environment.homeDirectory
      case 'h':
        return tokens.hostName
      case 'n':
        return tokens.alias
      case 'p':
        return String(tokens.port)
      case 'r':
        return tokens.remoteUser
      case 'u':
        return environment.localUser
      default:
        return '%'
    }
  })
  return expandHome(withTokens, environment.homeDirectory)
}

export interface JumpSpec {
  host: string
  user: string | null
  port: number | null
}

/** Parses one ProxyJump element: `[user@]host[:port]`, `[user@][v6]:port` or an ssh:// URI. */
export const parseJumpSpec = (value: string): JumpSpec | null => {
  const withoutScheme = value.startsWith('ssh://') ? value.slice('ssh://'.length) : value
  const at = withoutScheme.lastIndexOf('@')
  const user = at >= 0 ? withoutScheme.slice(0, at) : null
  const hostPort = at >= 0 ? withoutScheme.slice(at + 1) : withoutScheme
  const bracketed = /^\[([^\]]+)\](?::(\d+))?$/.exec(hostPort)
  const plain = /^([^:[\]]+)(?::(\d+))?$/.exec(hostPort)
  const match = bracketed ?? plain
  if (!match || (user !== null && !user)) return null
  return { host: match[1], user, port: match[2] ? Number(match[2]) : null }
}

/** Recognizes `ssh [opts] -W %h:%p host` ProxyCommands, which are equivalent to ProxyJump. */
export const proxyCommandJump = (command: string): string | null => {
  const tokens = command.trim().split(/\s+/)
  if (path.basename(tokens[0] ?? '') !== 'ssh') return null
  const forwardIndex = tokens.indexOf('-W')
  if (forwardIndex < 0 || tokens[forwardIndex + 1] !== '%h:%p') return null
  const rest = tokens.slice(1).filter((_token, index) => index + 1 !== forwardIndex && index + 1 !== forwardIndex + 1)
  // Only plain `-W` forwarding is equivalent; other options change how the jump host is reached.
  const target = rest.length === 1 ? rest[0] : null
  return target && !target.startsWith('-') ? target : null
}
