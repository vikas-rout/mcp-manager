import type { ClientId, HostEnv, ServerConfig, SourceDef, Transport } from './types'

export const CLIENT_LABELS: Record<ClientId, string> = {
  'claude-code': 'Claude Code',
  'claude-desktop': 'Claude Desktop',
  vscode: 'VS Code',
  cursor: 'Cursor',
  windsurf: 'Windsurf',
}

export function normPath(p: string): string {
  return p.replace(/\\/g, '/').replace(/\/+$/, '')
}

export function joinPath(...parts: string[]): string {
  return parts.map((p, i) => (i === 0 ? normPath(p) : normPath(p).replace(/^\/+/, ''))).join('/')
}

/** Per-OS application-data folder ("Application Support" on macOS). */
function appSupport(env: HostEnv): string {
  if (env.platform === 'win32') return normPath(env.appData ?? joinPath(env.home, 'AppData/Roaming'))
  if (env.platform === 'darwin') return joinPath(env.home, 'Library/Application Support')
  return joinPath(env.home, '.config')
}

/** Every config location MCP Manager knows, for this machine and workspace. */
export function listSources(env: HostEnv): SourceDef[] {
  const home = normPath(env.home)
  const ws = env.workspace ? normPath(env.workspace) : undefined
  const app = appSupport(env)
  const claudeJson = joinPath(home, '.claude.json')
  const out: SourceDef[] = []
  const add = (s: Omit<SourceDef, 'supportsToolToggle'>) =>
    out.push({ ...s, supportsToolToggle: s.client === 'claude-code' })

  add({ id: 'claude-code:user', client: 'claude-code', scope: 'user', label: 'User (all projects)', path: claudeJson, keyPath: ['mcpServers'] })
  if (ws) {
    add({ id: 'claude-code:project', client: 'claude-code', scope: 'project', label: 'Project (.mcp.json, shared)', path: joinPath(ws, '.mcp.json'), keyPath: ['mcpServers'] })
    add({ id: 'claude-code:local', client: 'claude-code', scope: 'local', label: 'Local (this project, private)', path: claudeJson, keyPath: ['projects', ws, 'mcpServers'] })
  }
  add({ id: 'claude-desktop:user', client: 'claude-desktop', scope: 'user', label: 'Claude Desktop app', path: joinPath(app, 'Claude/claude_desktop_config.json'), keyPath: ['mcpServers'] })
  add({ id: 'vscode:user', client: 'vscode', scope: 'user', label: 'User (all workspaces)', path: joinPath(app, 'Code/User/mcp.json'), keyPath: ['servers'] })
  if (ws) add({ id: 'vscode:project', client: 'vscode', scope: 'project', label: 'Workspace (.vscode/mcp.json)', path: joinPath(ws, '.vscode/mcp.json'), keyPath: ['servers'] })
  add({ id: 'cursor:user', client: 'cursor', scope: 'user', label: 'Global (~/.cursor)', path: joinPath(home, '.cursor/mcp.json'), keyPath: ['mcpServers'] })
  if (ws) add({ id: 'cursor:project', client: 'cursor', scope: 'project', label: 'Project (.cursor/mcp.json)', path: joinPath(ws, '.cursor/mcp.json'), keyPath: ['mcpServers'] })
  add({ id: 'windsurf:user', client: 'windsurf', scope: 'user', label: 'Windsurf', path: joinPath(home, '.codeium/windsurf/mcp_config.json'), keyPath: ['mcpServers'] })
  return out
}

/** Claude Code stores per-tool disables as permission deny rules here. */
export function claudeSettingsPath(env: HostEnv): string {
  return joinPath(env.home, '.claude/settings.json')
}

/** Where servers that are switched off are kept until switched on again. */
export function stashPath(env: HostEnv): string {
  return joinPath(env.home, '.mcp-manager/disabled.json')
}

export function transportOf(c: ServerConfig): Transport {
  const t = String(c.type ?? '').toLowerCase()
  if (t === 'sse') return 'sse'
  if (t === 'http' || t === 'streamable-http' || t === 'streamablehttp') return 'http'
  if (t === 'stdio') return 'stdio'
  if (c.url || c.serverUrl) return 'http'
  return 'stdio'
}

/**
 * Shapes a config the way the target client expects it. Clients differ in
 * small ways: Claude Desktop only runs stdio, Windsurf calls the URL
 * `serverUrl`, VS Code and Claude Code want an explicit `type`.
 */
export function adaptConfig(c: ServerConfig, client: ClientId): ServerConfig {
  const t = transportOf(c)
  const out: ServerConfig = { ...c }
  const url = (c.url ?? c.serverUrl) as string | undefined
  delete out.serverUrl
  if (t === 'stdio') {
    delete out.url
    delete out.headers
    if (client === 'vscode' || client === 'claude-code') out.type = 'stdio'
    else delete out.type
  } else {
    delete out.command
    delete out.args
    delete out.cwd
    if (client === 'windsurf') {
      delete out.url
      out.serverUrl = url
      delete out.type
    } else {
      out.url = url
      if (client === 'cursor') delete out.type
      else out.type = t
    }
  }
  for (const k of ['env', 'headers', 'args'] as const) {
    const v = out[k]
    if (v && typeof v === 'object' && Object.keys(v).length === 0) delete out[k]
  }
  return out
}

/** Problems that would keep the client from starting the server. */
export function validateConfig(name: string, c: ServerConfig, client?: ClientId): string[] {
  const errs: string[] = []
  if (!name.trim()) errs.push('Name is required.')
  else if (!/^[A-Za-z0-9_.@-]+$/.test(name)) errs.push('Name may use letters, digits, - _ . @ only.')
  const t = transportOf(c)
  if (t === 'stdio') {
    if (!c.command || !String(c.command).trim()) errs.push('Command is required for a stdio server.')
  } else {
    const url = String(c.url ?? c.serverUrl ?? '')
    if (!/^https?:\/\/.+/i.test(url)) errs.push('URL must start with http:// or https://.')
    if (client === 'claude-desktop') errs.push('Claude Desktop config only runs stdio servers; add remote servers as connectors in the app.')
  }
  return errs
}
