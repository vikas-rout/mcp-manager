import { ensureAt, getAt, parseJsonc } from './jsonc'
import { adaptConfig, claudeSettingsPath, listSources, stashPath, transportOf, validateConfig } from './sources'
import type { HostEnv, HostIO, ServerConfig, ServerEntry, SourceDef, SourceState } from './types'

type Stash = Record<string, Record<string, ServerConfig>>

/** Claude Code's spelling of a server name inside a tool name. */
export function toolRuleName(server: string, tool?: string): string {
  const clean = (s: string) => s.replace(/[^A-Za-z0-9_-]/g, '_')
  return tool ? `mcp__${clean(server)}__${clean(tool)}` : `mcp__${clean(server)}`
}

export class McpManager {
  constructor(private io: HostIO, private env: HostEnv) {}

  sources(): SourceDef[] {
    return listSources(this.env)
  }

  source(id: string): SourceDef {
    const s = this.sources().find(x => x.id === id)
    if (!s) throw new Error(`Unknown config source: ${id}`)
    return s
  }

  private stashKey(s: SourceDef): string {
    return `${s.path}#${s.keyPath.join('/')}`
  }

  private async readJson(path: string): Promise<{ exists: boolean; data: Record<string, unknown> }> {
    const text = await this.io.read(path)
    if (text === undefined) return { exists: false, data: {} }
    const data = parseJsonc(text)
    if (data === null || typeof data !== 'object' || Array.isArray(data)) throw new Error(`${path} is not a JSON object`)
    return { exists: true, data: data as Record<string, unknown> }
  }

  private async writeJson(path: string, data: unknown): Promise<void> {
    await this.io.write(path, JSON.stringify(data, null, 2) + '\n')
  }

  private async readStash(): Promise<Stash> {
    try {
      return (await this.readJson(stashPath(this.env))).data as Stash
    } catch {
      return {}
    }
  }

  private async denyRules(): Promise<string[]> {
    try {
      const { data } = await this.readJson(claudeSettingsPath(this.env))
      const deny = getAt(data, ['permissions', 'deny'])
      return Array.isArray(deny) ? deny.filter((x): x is string => typeof x === 'string') : []
    } catch {
      return []
    }
  }

  /** Every source with its servers, enabled and switched-off alike. */
  async list(): Promise<SourceState[]> {
    const stash = await this.readStash()
    const deny = await this.denyRules()
    const out: SourceState[] = []
    for (const s of this.sources()) {
      const state: SourceState = { ...s, exists: false, servers: [] }
      try {
        const { exists, data } = await this.readJson(s.path)
        state.exists = exists
        const live = getAt(data, s.keyPath)
        const entry = (name: string, config: ServerConfig, enabled: boolean): ServerEntry => {
          const prefix = toolRuleName(name) + '__'
          return {
            name,
            sourceId: s.id,
            config,
            enabled,
            transport: transportOf(config),
            disabledTools: s.supportsToolToggle ? deny.filter(r => r.startsWith(prefix)).map(r => r.slice(prefix.length)) : [],
          }
        }
        if (live && typeof live === 'object') {
          for (const [name, config] of Object.entries(live as Record<string, ServerConfig>)) {
            if (config && typeof config === 'object') state.servers.push(entry(name, config, true))
          }
        }
        for (const [name, config] of Object.entries(stash[this.stashKey(s)] ?? {})) {
          if (!state.servers.some(x => x.name === name)) state.servers.push(entry(name, config, false))
        }
        state.servers.sort((a, b) => a.name.localeCompare(b.name))
      } catch (err) {
        state.error = err instanceof Error ? err.message : String(err)
      }
      out.push(state)
    }
    return out
  }

  /** Adds or replaces a server. `previousName` renames an existing one. */
  async save(sourceId: string, name: string, config: ServerConfig, previousName?: string): Promise<void> {
    const s = this.source(sourceId)
    const adapted = adaptConfig(config, s.client)
    const errs = validateConfig(name, adapted, s.client)
    if (errs.length) throw new Error(errs.join(' '))
    const stash = await this.readStash()
    const key = this.stashKey(s)
    const stashed = stash[key] ?? {}
    // A switched-off server is edited where it is kept.
    if (previousName && stashed[previousName]) {
      delete stashed[previousName]
      stashed[name] = adapted
      stash[key] = stashed
      await this.writeJson(stashPath(this.env), stash)
      return
    }
    const { data } = await this.readJson(s.path)
    const servers = ensureAt(data, s.keyPath)
    if (name !== previousName && (servers[name] || stashed[name])) throw new Error(`A server named "${name}" already exists in ${s.label}.`)
    if (previousName && previousName !== name) delete servers[previousName]
    servers[name] = adapted
    await this.writeJson(s.path, data)
  }

  async remove(sourceId: string, name: string): Promise<void> {
    const s = this.source(sourceId)
    const stash = await this.readStash()
    const key = this.stashKey(s)
    if (stash[key]?.[name]) {
      delete stash[key][name]
      await this.writeJson(stashPath(this.env), stash)
    }
    const { exists, data } = await this.readJson(s.path)
    const servers = getAt(data, s.keyPath) as Record<string, unknown> | undefined
    if (exists && servers && name in servers) {
      delete servers[name]
      await this.writeJson(s.path, data)
    }
  }

  /**
   * Switching a server off moves its definition out of the client's config
   * into MCP Manager's own file, so every client stops starting it; switching
   * it on moves it back unchanged.
   */
  async setEnabled(sourceId: string, name: string, enabled: boolean): Promise<void> {
    const s = this.source(sourceId)
    const stash = await this.readStash()
    const key = this.stashKey(s)
    const { data } = await this.readJson(s.path)
    const servers = ensureAt(data, s.keyPath)
    if (enabled) {
      const config = stash[key]?.[name]
      if (!config) return
      servers[name] = config
      await this.writeJson(s.path, data)
      const rest = { ...stash[key] }
      delete rest[name]
      if (Object.keys(rest).length === 0) delete stash[key]
      else stash[key] = rest
    } else {
      const config = servers[name] as ServerConfig | undefined
      if (!config) return
      stash[key] = { ...(stash[key] ?? {}), [name]: config }
      await this.writeJson(stashPath(this.env), stash)
      delete servers[name]
      await this.writeJson(s.path, data)
      return
    }
    await this.writeJson(stashPath(this.env), stash)
  }

  /** Claude Code only: a disabled tool is a `permissions.deny` rule. */
  async setToolEnabled(sourceId: string, server: string, tool: string, enabled: boolean): Promise<void> {
    const s = this.source(sourceId)
    if (!s.supportsToolToggle) throw new Error(`${s.label} has no per-tool switch.`)
    const path = claudeSettingsPath(this.env)
    const { data } = await this.readJson(path)
    const perms = ensureAt(data, ['permissions'])
    const deny = Array.isArray(perms.deny) ? (perms.deny as string[]) : []
    const rule = toolRuleName(server, tool)
    perms.deny = enabled ? deny.filter(r => r !== rule) : deny.includes(rule) ? deny : [...deny, rule]
    await this.writeJson(path, data)
  }

  /** Copies a server into another client's config, adapting its shape. */
  async copy(fromSourceId: string, name: string, toSourceId: string, newName = name): Promise<void> {
    const all = await this.list()
    const server = all.find(s => s.id === fromSourceId)?.servers.find(x => x.name === name)
    if (!server) throw new Error(`Server "${name}" not found.`)
    await this.save(toSourceId, newName, server.config)
  }

  /** Imports every server in a pasted `{ "mcpServers": {...} }` / `{ "servers": {...} }` / `{ name: config }` blob. */
  async importJson(sourceId: string, text: string): Promise<string[]> {
    const parsed = parseJsonc(text) as Record<string, unknown>
    const servers = (parsed.mcpServers ?? parsed.servers ?? parsed) as Record<string, ServerConfig>
    const looksLikeOne = typeof parsed.command === 'string' || typeof parsed.url === 'string'
    if (looksLikeOne) throw new Error('Paste the server with its name: { "name": { "command": ... } }')
    const added: string[] = []
    for (const [name, config] of Object.entries(servers)) {
      if (!config || typeof config !== 'object') continue
      await this.save(sourceId, name, config)
      added.push(name)
    }
    if (!added.length) throw new Error('No servers found in the pasted JSON.')
    return added
  }
}
