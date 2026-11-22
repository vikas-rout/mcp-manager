// Talks just enough MCP (JSON-RPC 2.0) to check a server: initialize, then
// list its tools, resources and prompts. Hosts supply the transport.
import { transportOf } from './sources'
import type { ProbeResult, ServerConfig } from './types'

export const PROTOCOL_VERSION = '2025-06-18'
export const CLIENT_INFO = { name: 'mcp-manager', version: '0.1.0' }

type Json = Record<string, unknown>

/** Expands ${VAR}, ${env:VAR} and $VAR from `vars`. Unknown inputs are reported. */
export function expandVars(value: string, vars: Record<string, string | undefined>, missing: Set<string>): string {
  return value.replace(/\$\{(env:)?([A-Za-z_][A-Za-z0-9_]*)(:-([^}]*))?\}|\$\{(input|workspaceFolder|userHome):?([^}]*)\}/g, (m, _e, name, _d, dflt, special, arg) => {
    if (special === 'userHome') return vars.HOME ?? vars.USERPROFILE ?? m
    if (special === 'workspaceFolder') return vars.__WORKSPACE__ ?? m
    if (special === 'input') {
      missing.add(`input:${arg}`)
      return m
    }
    const v = vars[name]
    if (v !== undefined) return v
    if (dflt !== undefined) return dflt
    missing.add(name)
    return m
  })
}

export interface ResolvedLaunch {
  command: string
  args: string[]
  env: Record<string, string>
  cwd?: string
  missing: string[]
}

export function resolveStdio(c: ServerConfig, vars: Record<string, string | undefined>): ResolvedLaunch {
  const missing = new Set<string>()
  const x = (s: string) => expandVars(s, vars, missing)
  const env: Record<string, string> = {}
  for (const [k, v] of Object.entries(c.env ?? {})) env[k] = x(String(v))
  return {
    command: x(String(c.command ?? '')),
    args: (c.args ?? []).map(a => x(String(a))),
    env,
    cwd: c.cwd ? x(String(c.cwd)) : undefined,
    missing: [...missing],
  }
}

function emptyResult(): ProbeResult {
  return { ok: false, durationMs: 0, tools: [], resources: [], prompts: [], log: [] }
}

/**
 * The client side of a probe as a small state machine. `start()` gives the
 * first messages; feed each message the server sends to `receive()`, which
 * gives what to send next. `eager` sends every request at once, for hosts
 * that can only write the server's input in one go.
 */
export class ProbeSession {
  readonly result: ProbeResult = emptyResult()
  private pending = new Set<number>()
  done = false

  constructor(private eager = false) {}

  private req(id: number, method: string, params: Json = {}): Json {
    this.pending.add(id)
    return { jsonrpc: '2.0', id, method, params }
  }

  private lists(): Json[] {
    return [
      { jsonrpc: '2.0', method: 'notifications/initialized' },
      this.req(2, 'tools/list'),
      this.req(3, 'resources/list'),
      this.req(4, 'prompts/list'),
    ]
  }

  start(): Json[] {
    const init = this.req(1, 'initialize', { protocolVersion: PROTOCOL_VERSION, capabilities: {}, clientInfo: CLIENT_INFO })
    return this.eager ? [init, ...this.lists()] : [init]
  }

  receive(msg: Json): Json[] {
    const id = typeof msg.id === 'number' ? msg.id : undefined
    // Requests from the server (ping, roots/list...) get an empty answer.
    if (typeof msg.method === 'string') {
      if (msg.id === undefined) return []
      const result = msg.method === 'roots/list' ? { roots: [] } : {}
      return [{ jsonrpc: '2.0', id: msg.id, result }]
    }
    if (id === undefined || !this.pending.has(id)) return []
    this.pending.delete(id)
    const error = msg.error as Json | undefined
    const result = (msg.result ?? {}) as Json
    let out: Json[] = []
    if (id === 1) {
      if (error) {
        this.fail(`initialize failed: ${String(error.message ?? JSON.stringify(error))}`)
        return []
      }
      const info = (result.serverInfo ?? {}) as Json
      this.result.serverName = info.name as string | undefined
      this.result.serverVersion = info.version as string | undefined
      this.result.protocolVersion = result.protocolVersion as string | undefined
      this.result.instructions = result.instructions as string | undefined
      this.result.ok = true
      if (!this.eager) out = this.lists()
    } else if (!error) {
      if (id === 2) this.result.tools = ((result.tools ?? []) as Json[]).map(t => ({ name: String(t.name), description: t.description as string | undefined }))
      if (id === 3) this.result.resources = ((result.resources ?? []) as Json[]).map(r => ({ uri: String(r.uri), name: r.name as string | undefined, description: r.description as string | undefined }))
      if (id === 4) this.result.prompts = ((result.prompts ?? []) as Json[]).map(p => ({ name: String(p.name), description: p.description as string | undefined }))
    }
    if (this.pending.size === 0 && this.result.ok) this.done = true
    return out
  }

  fail(error: string): void {
    if (!this.result.error) this.result.error = error
    this.result.ok = false
    this.done = true
  }
}

/** Splits a stream of newline-delimited JSON-RPC into messages. */
export class LineReader {
  private buf = ''
  constructor(private onMessage: (m: Json) => void, private onNoise: (line: string) => void) {}
  push(text: string): void {
    this.buf += text
    let i: number
    while ((i = this.buf.indexOf('\n')) >= 0) {
      const line = this.buf.slice(0, i).trim()
      this.buf = this.buf.slice(i + 1)
      if (!line) continue
      try {
        const m = JSON.parse(line)
        if (m && typeof m === 'object') this.onMessage(m)
        else this.onNoise(line)
      } catch {
        this.onNoise(line)
      }
    }
  }
}

export interface FetchLike {
  (url: string, init: { method: string; headers: Record<string, string>; body?: string }): Promise<{
    status: number
    headers: Record<string, string>
    text: string
  }>
}

/** Reads JSON-RPC messages from a plain JSON or an SSE (text/event-stream) body. */
export function parseHttpBody(text: string, contentType: string): Json[] {
  if (contentType.includes('text/event-stream') || /^(event|data):/m.test(text.trimStart().slice(0, 20))) {
    const out: Json[] = []
    for (const block of text.split(/\r?\n\r?\n/)) {
      const data = block
        .split(/\r?\n/)
        .filter(l => l.startsWith('data:'))
        .map(l => l.slice(5).trimStart())
        .join('\n')
      if (!data) continue
      try {
        out.push(JSON.parse(data))
      } catch {
        /* not JSON */
      }
    }
    return out
  }
  if (!text.trim()) return []
  const parsed = JSON.parse(text)
  return Array.isArray(parsed) ? parsed : [parsed]
}

function lowerKeys(h: Record<string, string>): Record<string, string> {
  const out: Record<string, string> = {}
  for (const [k, v] of Object.entries(h)) out[k.toLowerCase()] = v
  return out
}

/** Probes a Streamable HTTP server. Legacy SSE-only servers are reported as reachable but not listed. */
export async function probeHttp(c: ServerConfig, fetchFn: FetchLike, vars: Record<string, string | undefined>, now: () => number): Promise<ProbeResult> {
  const started = now()
  const session = new ProbeSession(false)
  const missing = new Set<string>()
  const url = expandVars(String(c.url ?? c.serverUrl ?? ''), vars, missing)
  const baseHeaders: Record<string, string> = {}
  for (const [k, v] of Object.entries(c.headers ?? {})) baseHeaders[k] = expandVars(String(v), vars, missing)
  const r = session.result
  if (missing.size) r.log.push(`Unresolved variables: ${[...missing].join(', ')}`)
  let sessionId: string | undefined
  const send = async (msgs: Json[]): Promise<void> => {
    for (const m of msgs) {
      const headers: Record<string, string> = {
        ...baseHeaders,
        'content-type': 'application/json',
        accept: 'application/json, text/event-stream',
        'mcp-protocol-version': PROTOCOL_VERSION,
      }
      if (sessionId) headers['mcp-session-id'] = sessionId
      const res = await fetchFn(url, { method: 'POST', headers, body: JSON.stringify(m) })
      const h = lowerKeys(res.headers)
      if (h['mcp-session-id']) sessionId = h['mcp-session-id']
      r.log.push(`POST ${String(m.method)} → ${res.status}`)
      if (res.status === 401 || res.status === 403) {
        session.fail(`Server needs authorization (HTTP ${res.status}). Sign in from the client (e.g. /mcp in Claude Code) or add an Authorization header.`)
        return
      }
      if (res.status >= 400) {
        session.fail(`HTTP ${res.status}: ${res.text.slice(0, 300)}`)
        return
      }
      if (m.id === undefined) continue
      for (const reply of parseHttpBody(res.text, h['content-type'] ?? '')) {
        await send(session.receive(reply))
        if (session.done) return
      }
    }
  }
  try {
    if (transportOf(c) === 'sse') {
      const res = await fetchFn(url, { method: 'GET', headers: { ...baseHeaders, accept: 'text/event-stream' } })
      r.ok = res.status < 400
      if (!r.ok) r.error = `HTTP ${res.status}`
      else r.log.push('SSE endpoint reachable (legacy transport: tools are listed by the client).')
    } else {
      await send(session.start())
      if (!session.done && !r.error) session.fail('Server did not answer every request.')
    }
  } catch (err) {
    session.fail(err instanceof Error ? err.message : String(err))
  }
  r.durationMs = now() - started
  return r
}
