// Pure document extension predicates shared across main, preload, and renderer.

export type DocumentKind = 'markdown' | 'csv' | 'code'

export const MARKDOWN_EXTENSIONS: readonly string[] = Object.freeze([
  'markdown',
  'mdown',
  'mkdn',
  'md',
  'mkd',
  'mdwn',
  'mdtxt',
  'mdtext',
  'mdx',
  'text',
  'txt'
])

export const MARKDOWN_INCLUSIONS: readonly string[] = Object.freeze(
  MARKDOWN_EXTENSIONS.map((x) => '*.' + x)
)

export const CSV_EXTENSIONS: readonly string[] = Object.freeze(['csv'])

export const CSV_INCLUSIONS: readonly string[] = Object.freeze(
  CSV_EXTENSIONS.map((x) => '*.' + x)
)

export const CODE_EXTENSIONS: readonly string[] = Object.freeze([
  // Config & data formats
  'cfg',
  'conf',
  'config',
  'ini',
  'properties',
  'env',
  'toml',
  'yaml',
  'yml',
  'json',
  'jsonc',
  'json5',
  'xml',
  'plist',
  'tsv',
  'log',
  'diff',
  'patch',
  'gitignore',
  'dockerignore',
  'editorconfig',
  'npmrc',
  'bashrc',
  'zshrc',
  'profile',
  // Scripting & shell
  'py',
  'pyw',
  'pyi',
  'sh',
  'bash',
  'zsh',
  'fish',
  'bat',
  'cmd',
  'ps1',
  'psm1',
  'psd1',
  'rb',
  'pl',
  'pm',
  'lua',
  'r',
  // Web & frontend
  'js',
  'mjs',
  'cjs',
  'jsx',
  'ts',
  'mts',
  'cts',
  'tsx',
  'vue',
  'html',
  'htm',
  'css',
  'scss',
  'sass',
  'less',
  // Systems & backend
  'c',
  'h',
  'cpp',
  'cc',
  'cxx',
  'hpp',
  'hh',
  'hxx',
  'cs',
  'java',
  'kt',
  'kts',
  'scala',
  'go',
  'rs',
  'swift',
  'm',
  'mm',
  'php',
  'dart',
  'zig',
  'groovy',
  'gradle',
  'hs',
  'erl',
  'clj',
  'cljs',
  'jl',
  'tcl',
  'cmake',
  'mk',
  // Database, templates & infrastructure
  'sql',
  'graphql',
  'gql',
  'proto',
  'tf',
  'tfvars',
  'hcl',
  'nginx',
  'dockerfile',
  'service',
  'socket',
  'timer',
  'j2',
  'jinja',
  'jinja2'
])

export const CODE_FILENAMES: readonly string[] = Object.freeze([
  'makefile',
  'dockerfile',
  'vagrantfile',
  'procfile',
  'gemfile',
  'rakefile',
  'justfile',
  'hosts'
])

export const SUPPORTED_DOCUMENT_EXTENSIONS: readonly string[] = Object.freeze([
  ...MARKDOWN_EXTENSIONS,
  ...CSV_EXTENSIONS,
  ...CODE_EXTENSIONS
])

export const SUPPORTED_DOCUMENT_INCLUSIONS: readonly string[] = Object.freeze([
  ...SUPPORTED_DOCUMENT_EXTENSIONS.map((x) => '*.' + x),
  'Makefile',
  'Dockerfile',
  'Vagrantfile',
  'Procfile',
  'Gemfile',
  'Rakefile',
  'Justfile'
])

const basenameLower = (filename: string): string => {
  const normalized = filename.replace(/\\/g, '/')
  const slashIndex = normalized.lastIndexOf('/')
  return (slashIndex >= 0 ? normalized.slice(slashIndex + 1) : normalized).toLowerCase()
}

export const hasMarkdownExtension = (filename: string): boolean => {
  if (!filename || typeof filename !== 'string') return false
  const lower = filename.toLowerCase()
  return MARKDOWN_EXTENSIONS.some((ext) => lower.endsWith(`.${ext}`))
}

export const hasCsvExtension = (filename: string): boolean => {
  if (!filename || typeof filename !== 'string') return false
  const lower = filename.toLowerCase()
  return CSV_EXTENSIONS.some((ext) => lower.endsWith(`.${ext}`))
}

export const hasCodeExtension = (filename: string): boolean => {
  if (!filename || typeof filename !== 'string') return false
  const base = basenameLower(filename)
  if (!base) return false
  if (CODE_FILENAMES.includes(base)) return true
  return CODE_EXTENSIONS.some((ext) => base.endsWith(`.${ext}`))
}

export const hasSupportedDocumentExtension = (filename: string): boolean =>
  hasMarkdownExtension(filename) || hasCsvExtension(filename) || hasCodeExtension(filename)

export const getDocumentKind = (filename: string): DocumentKind => {
  if (hasCsvExtension(filename)) return 'csv'
  if (hasCodeExtension(filename)) return 'code'
  return 'markdown'
}
