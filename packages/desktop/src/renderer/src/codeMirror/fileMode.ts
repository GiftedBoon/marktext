export interface CodeFileLanguage {
  label: string
  // CodeMirror mode module name under `codemirror/mode/<mode>/<mode>.js`, or null for plain text.
  mode: string | null
  // MIME or mode spec passed to `cm.setOption('mode', mime || mode)`.
  mime: string | null
}

const PLAIN_TEXT: CodeFileLanguage = {
  label: 'Plain Text',
  mode: null,
  mime: null
}

const FILENAME_LANGUAGE_MAP: Record<string, CodeFileLanguage> = {
  dockerfile: { label: 'Dockerfile', mode: 'dockerfile', mime: 'text/x-dockerfile' },
  makefile: { label: 'Makefile', mode: 'shell', mime: 'text/x-sh' },
  gemfile: { label: 'Ruby', mode: 'ruby', mime: 'text/x-ruby' },
  rakefile: { label: 'Ruby', mode: 'ruby', mime: 'text/x-ruby' },
  vagrantfile: { label: 'Ruby', mode: 'ruby', mime: 'text/x-ruby' },
  procfile: { label: 'Procfile', mode: 'properties', mime: 'text/x-properties' },
  justfile: { label: 'Justfile', mode: 'shell', mime: 'text/x-sh' },
  hosts: { label: 'Config', mode: 'properties', mime: 'text/x-properties' }
}

const EXTENSION_LANGUAGE_MAP: Record<string, CodeFileLanguage> = {
  // Config & data formats
  cfg: { label: 'Config (.cfg)', mode: 'properties', mime: 'text/x-properties' },
  conf: { label: 'Config (.conf)', mode: 'properties', mime: 'text/x-properties' },
  config: { label: 'Config', mode: 'properties', mime: 'text/x-properties' },
  ini: { label: 'INI', mode: 'properties', mime: 'text/x-ini' },
  properties: { label: 'Properties', mode: 'properties', mime: 'text/x-properties' },
  env: { label: 'Env', mode: 'properties', mime: 'text/x-properties' },
  editorconfig: { label: 'EditorConfig', mode: 'properties', mime: 'text/x-ini' },
  gitignore: { label: 'Git Ignore', mode: 'properties', mime: 'text/x-properties' },
  dockerignore: { label: 'Docker Ignore', mode: 'properties', mime: 'text/x-properties' },
  npmrc: { label: 'NPM Config', mode: 'properties', mime: 'text/x-ini' },
  service: { label: 'Systemd Unit', mode: 'properties', mime: 'text/x-ini' },
  socket: { label: 'Systemd Unit', mode: 'properties', mime: 'text/x-ini' },
  timer: { label: 'Systemd Unit', mode: 'properties', mime: 'text/x-ini' },
  toml: { label: 'TOML', mode: 'toml', mime: 'text/x-toml' },
  yaml: { label: 'YAML', mode: 'yaml', mime: 'text/x-yaml' },
  yml: { label: 'YAML', mode: 'yaml', mime: 'text/x-yaml' },
  json: { label: 'JSON', mode: 'javascript', mime: 'application/json' },
  jsonc: { label: 'JSONC', mode: 'javascript', mime: 'application/json' },
  json5: { label: 'JSON5', mode: 'javascript', mime: 'application/json' },
  xml: { label: 'XML', mode: 'xml', mime: 'application/xml' },
  plist: { label: 'XML Plist', mode: 'xml', mime: 'application/xml' },
  tsv: { label: 'TSV', mode: null, mime: null },
  log: { label: 'Log', mode: null, mime: null },
  diff: { label: 'Diff', mode: 'diff', mime: 'text/x-diff' },
  patch: { label: 'Patch', mode: 'diff', mime: 'text/x-diff' },
  // Scripting & shell
  py: { label: 'Python', mode: 'python', mime: 'text/x-python' },
  pyw: { label: 'Python', mode: 'python', mime: 'text/x-python' },
  pyi: { label: 'Python Stub', mode: 'python', mime: 'text/x-python' },
  sh: { label: 'Shell', mode: 'shell', mime: 'text/x-sh' },
  bash: { label: 'Bash', mode: 'shell', mime: 'text/x-sh' },
  zsh: { label: 'Zsh', mode: 'shell', mime: 'text/x-sh' },
  fish: { label: 'Fish', mode: 'shell', mime: 'text/x-sh' },
  bashrc: { label: 'Bash', mode: 'shell', mime: 'text/x-sh' },
  zshrc: { label: 'Zsh', mode: 'shell', mime: 'text/x-sh' },
  profile: { label: 'Shell', mode: 'shell', mime: 'text/x-sh' },
  bat: { label: 'Batch', mode: null, mime: null },
  cmd: { label: 'Batch', mode: null, mime: null },
  ps1: { label: 'PowerShell', mode: 'powershell', mime: 'application/x-powershell' },
  psm1: { label: 'PowerShell', mode: 'powershell', mime: 'application/x-powershell' },
  psd1: { label: 'PowerShell', mode: 'powershell', mime: 'application/x-powershell' },
  rb: { label: 'Ruby', mode: 'ruby', mime: 'text/x-ruby' },
  pl: { label: 'Perl', mode: 'perl', mime: 'text/x-perl' },
  pm: { label: 'Perl', mode: 'perl', mime: 'text/x-perl' },
  lua: { label: 'Lua', mode: 'lua', mime: 'text/x-lua' },
  r: { label: 'R', mode: 'r', mime: 'text/x-rsrc' },
  // Web & frontend
  js: { label: 'JavaScript', mode: 'javascript', mime: 'text/javascript' },
  mjs: { label: 'JavaScript', mode: 'javascript', mime: 'text/javascript' },
  cjs: { label: 'JavaScript', mode: 'javascript', mime: 'text/javascript' },
  jsx: { label: 'JSX', mode: 'jsx', mime: 'text/jsx' },
  ts: { label: 'TypeScript', mode: 'javascript', mime: 'text/typescript' },
  mts: { label: 'TypeScript', mode: 'javascript', mime: 'text/typescript' },
  cts: { label: 'TypeScript', mode: 'javascript', mime: 'text/typescript' },
  tsx: { label: 'TSX', mode: 'jsx', mime: 'text/typescript-jsx' },
  vue: { label: 'Vue', mode: 'vue', mime: 'text/x-vue' },
  html: { label: 'HTML', mode: 'htmlmixed', mime: 'text/html' },
  htm: { label: 'HTML', mode: 'htmlmixed', mime: 'text/html' },
  css: { label: 'CSS', mode: 'css', mime: 'text/css' },
  scss: { label: 'SCSS', mode: 'css', mime: 'text/x-scss' },
  less: { label: 'Less', mode: 'css', mime: 'text/x-less' },
  sass: { label: 'Sass', mode: 'sass', mime: 'text/x-sass' },
  // Systems & backend
  c: { label: 'C', mode: 'clike', mime: 'text/x-csrc' },
  h: { label: 'C Header', mode: 'clike', mime: 'text/x-csrc' },
  cpp: { label: 'C++', mode: 'clike', mime: 'text/x-c++src' },
  cc: { label: 'C++', mode: 'clike', mime: 'text/x-c++src' },
  cxx: { label: 'C++', mode: 'clike', mime: 'text/x-c++src' },
  hpp: { label: 'C++ Header', mode: 'clike', mime: 'text/x-c++src' },
  hh: { label: 'C++ Header', mode: 'clike', mime: 'text/x-c++src' },
  hxx: { label: 'C++ Header', mode: 'clike', mime: 'text/x-c++src' },
  cs: { label: 'C#', mode: 'clike', mime: 'text/x-csharp' },
  java: { label: 'Java', mode: 'clike', mime: 'text/x-java' },
  kt: { label: 'Kotlin', mode: 'clike', mime: 'text/x-kotlin' },
  kts: { label: 'Kotlin', mode: 'clike', mime: 'text/x-kotlin' },
  scala: { label: 'Scala', mode: 'clike', mime: 'text/x-scala' },
  go: { label: 'Go', mode: 'go', mime: 'text/x-go' },
  rs: { label: 'Rust', mode: 'rust', mime: 'text/x-rustsrc' },
  swift: { label: 'Swift', mode: 'swift', mime: 'text/x-swift' },
  m: { label: 'Objective-C', mode: 'clike', mime: 'text/x-objectivec' },
  mm: { label: 'Objective-C++', mode: 'clike', mime: 'text/x-objectivec++' },
  php: { label: 'PHP', mode: 'php', mime: 'application/x-httpd-php' },
  dart: { label: 'Dart', mode: 'dart', mime: 'application/dart' },
  zig: { label: 'Zig', mode: null, mime: null },
  groovy: { label: 'Groovy', mode: 'groovy', mime: 'text/x-groovy' },
  gradle: { label: 'Gradle', mode: 'groovy', mime: 'text/x-groovy' },
  hs: { label: 'Haskell', mode: 'haskell', mime: 'text/x-haskell' },
  erl: { label: 'Erlang', mode: 'erlang', mime: 'text/x-erlang' },
  clj: { label: 'Clojure', mode: 'clojure', mime: 'text/x-clojure' },
  cljs: { label: 'ClojureScript', mode: 'clojure', mime: 'text/x-clojure' },
  jl: { label: 'Julia', mode: 'julia', mime: 'text/x-julia' },
  tcl: { label: 'Tcl', mode: 'tcl', mime: 'text/x-tcl' },
  cmake: { label: 'CMake', mode: 'cmake', mime: 'text/x-cmake' },
  mk: { label: 'Makefile', mode: 'shell', mime: 'text/x-sh' },
  // Database, templates & infrastructure
  sql: { label: 'SQL', mode: 'sql', mime: 'text/x-sql' },
  graphql: { label: 'GraphQL', mode: null, mime: null },
  gql: { label: 'GraphQL', mode: null, mime: null },
  proto: { label: 'Protobuf', mode: 'protobuf', mime: 'text/x-protobuf' },
  tf: { label: 'Terraform', mode: null, mime: null },
  tfvars: { label: 'Terraform', mode: null, mime: null },
  hcl: { label: 'HCL', mode: null, mime: null },
  nginx: { label: 'Nginx', mode: 'nginx', mime: 'text/x-nginx-conf' },
  dockerfile: { label: 'Dockerfile', mode: 'dockerfile', mime: 'text/x-dockerfile' },
  j2: { label: 'Jinja2', mode: 'jinja2', mime: 'text/jinja2' },
  jinja: { label: 'Jinja2', mode: 'jinja2', mime: 'text/jinja2' },
  jinja2: { label: 'Jinja2', mode: 'jinja2', mime: 'text/jinja2' }
}

const basenameLower = (filename: string): string => {
  const normalized = filename.replace(/\\/g, '/')
  const idx = normalized.lastIndexOf('/')
  return (idx >= 0 ? normalized.slice(idx + 1) : normalized).toLowerCase()
}

export const resolveCodeLanguage = (filename: string): CodeFileLanguage => {
  if (!filename) return PLAIN_TEXT
  const base = basenameLower(filename)
  if (!base) return PLAIN_TEXT

  const exact = FILENAME_LANGUAGE_MAP[base]
  if (exact) return exact

  const dotIndex = base.lastIndexOf('.')
  if (dotIndex >= 0 && dotIndex < base.length - 1) {
    const ext = base.slice(dotIndex + 1)
    const matched = EXTENSION_LANGUAGE_MAP[ext]
    if (matched) return matched
  }

  return PLAIN_TEXT
}
