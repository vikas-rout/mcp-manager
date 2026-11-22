// Shared types for MCP Manager. Pure TypeScript: no Node, DOM or host APIs,
// so the same files run in the VS Code extension and in the Claude Code mod.

export type Transport = 'stdio' | 'http' | 'sse'

export type ClientId = 'claude-code' | 'claude-desktop' | 'vscode' | 'cursor' | 'windsurf'

export type Scope = 'user' | 'project' | 'local'

/** One server's definition as written in a client's config file. */
export interface ServerConfig {
  type?: string
  command?: string
  args?: string[]
  env?: Record<string, string>
  cwd?: string
  url?: string
  headers?: Record<string, string>
  [key: string]: unknown
}

/** A config file (or a part of one) that holds MCP servers. */
export interface SourceDef {
  id: string
  client: ClientId
  scope: Scope
  label: string
  /** Absolute path, forward slashes. */
  path: string
  /** JSON path from the file's root to the servers object. */
  keyPath: string[]
  /** Whether per-tool enable/disable is supported for this source. */
  supportsToolToggle: boolean
}

export interface ServerEntry {
  name: string
  sourceId: string
  config: ServerConfig
  enabled: boolean
  transport: Transport
  /** Tools disabled for this server (only for sources with supportsToolToggle). */
  disabledTools: string[]
}

export interface SourceState extends SourceDef {
  exists: boolean
  error?: string
  servers: ServerEntry[]
}

/** File access the host provides. Paths are absolute with forward slashes. */
export interface HostIO {
  read(path: string): Promise<string | undefined>
  write(path: string, text: string): Promise<void>
}

export interface HostEnv {
  home: string
  /** Windows %APPDATA%; absent elsewhere. */
  appData?: string
  platform: 'win32' | 'darwin' | 'linux'
  /** The open workspace / project folder, if any. */
  workspace?: string
}

export interface ToolInfo {
  name: string
  description?: string
}

export interface ProbeResult {
  ok: boolean
  durationMs: number
  serverName?: string
  serverVersion?: string
  protocolVersion?: string
  instructions?: string
  tools: ToolInfo[]
  resources: { uri: string; name?: string; description?: string }[]
  prompts: { name: string; description?: string }[]
  error?: string
  log: string[]
}
