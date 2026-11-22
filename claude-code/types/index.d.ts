// The mod's $.state contract. Self-contained by rule: these mirror the shared
// core's types (core/src/types.ts, core/src/registry.ts).

export type ServerConfig = {
  type?: string
  command?: string
  args?: string[]
  env?: Record<string, string>
  cwd?: string
  url?: string
  headers?: Record<string, string>
  [key: string]: unknown
}

export type ServerEntry = {
  name: string
  sourceId: string
  config: ServerConfig
  enabled: boolean
  transport: 'stdio' | 'http' | 'sse'
  disabledTools: string[]
}

export type SourceState = {
  id: string
  client: 'claude-code' | 'claude-desktop' | 'vscode' | 'cursor' | 'windsurf'
  scope: 'user' | 'project' | 'local'
  label: string
  path: string
  keyPath: string[]
  supportsToolToggle: boolean
  exists: boolean
  error?: string
  servers: ServerEntry[]
}

export type ProbeResult = {
  ok: boolean
  durationMs: number
  serverName?: string
  serverVersion?: string
  protocolVersion?: string
  instructions?: string
  tools: { name: string; description?: string }[]
  resources: { uri: string; name?: string; description?: string }[]
  prompts: { name: string; description?: string }[]
  error?: string
  log: string[]
}

export type RegistryInput = { name: string; description?: string; isRequired?: boolean; isSecret?: boolean; default?: string; kind: 'env' | 'header' }

export type RegistryItem = {
  id: string
  name: string
  title: string
  description: string
  version?: string
  repository?: string
  website?: string
  options: { label: string; config: ServerConfig; inputs: RegistryInput[] }[]
}

export type View = 'list' | 'form' | 'browse'

export type Draft = {
  previousName?: string
  target: string
  name: string
  type: 'stdio' | 'http' | 'sse'
  command: string
  args: string
  env: string
  cwd: string
  url: string
  headers: string
  json: string
  mode: 'form' | 'json'
  hint?: string
  extra?: ServerConfig
}

export type UiState = {
  view: View
  filter: string
  expanded: string[]
  confirmRemove?: string
  copyFrom?: string
  message?: { text: string; isError?: boolean }
  draft?: Draft
}

export type Registry = { query: string; items: RegistryItem[]; isCatalog: boolean; isLoading: boolean; error?: string }

export type LiveTool = { name: string; description?: string }

export type Status = Record<string, ProbeResult | 'checking'>

declare module 'claude-code' {
  interface PluginState {
    'mcp-manager': {
      ui: Shaped<UiState>
      sources: Shaped<SourceState[]>
      status: Shaped<Status>
      live: Shaped<Record<string, LiveTool[]>>
      registry: Shaped<Registry>
    }
  }
}
