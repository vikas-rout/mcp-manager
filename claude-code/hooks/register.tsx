// MCP Manager for Claude Code: a pane (Claude Code Desktop, the Claude panel
// in VS Code, or the terminal) to manage MCP servers across clients.
import { atom, read, update } from 'claude-code'
import type { EngineInterface as Engine, Register } from 'claude-code'

import { CATALOG, CLIENT_LABELS, LineReader, McpManager, ProbeSession, parseJsonc, parseRegistry, probeHttp, registrySearchUrl, resolveStdio, suggestName, toolRuleName, transportOf } from './core/index'
import type { HostEnv, HostIO, ProbeResult, RegistryItem, ServerConfig, ServerEntry, SourceState } from './core/index'
import type { Draft, LiveTool, Registry, Status, UiState } from '../types'


const PANE = 'mcp-manager'
const TITLE = 'MCP Manager'

const uiA = atom({ plugin: 'mcp-manager', key: 'ui' } as const, { view: 'list', filter: 'all', expanded: [] } as UiState, { shape: 'ui-1' })
const sourcesA = atom({ plugin: 'mcp-manager', key: 'sources' } as const, [] as SourceState[], { shape: 'sources-1' })
const statusA = atom({ plugin: 'mcp-manager', key: 'status' } as const, {} as Status, { shape: 'status-1' })
const liveA = atom({ plugin: 'mcp-manager', key: 'live' } as const, {} as Record<string, LiveTool[]>, { shape: 'live-1' })
const setUi = ($: Engine, fn: (s: UiState) => UiState) => update($, uiA, fn)
const setStatus = ($: Engine, fn: (s: Status) => Status) => update($, statusA, fn)
const registryA = atom({ plugin: 'mcp-manager', key: 'registry' } as const, { query: '', items: [], isCatalog: true, isLoading: false } as Registry, { shape: 'registry-1' })

// ---------- host adapters ----------

async function hostEnv($: Engine): Promise<HostEnv> {
  const isWin = (await $.env.get('OS')) === 'Windows_NT'
  const home = (isWin ? await $.env.get('USERPROFILE') : undefined) ?? (await $.env.get('HOME')) ?? ''
  const appData = isWin ? await $.env.get('APPDATA') : undefined
  const mac = !isWin && home.startsWith('/Users/')
  const workspace = (await $.session.root().catch(() => undefined)) ?? (await $.session.cwd())
  return { home: home.replace(/\\/g, '/'), appData, platform: isWin ? 'win32' : mac ? 'darwin' : 'linux', workspace: workspace.replace(/\\/g, '/') }
}

function hostIO($: Engine): HostIO {
  return {
    async read(path) {
      if (!(await $.fs.exists(path))) return undefined
      return (await $.fs.read(path)) as string
    },
    write: (path, text) => $.fs.write(path, text),
  }
}

async function manager($: Engine): Promise<{ mgr: McpManager; env: HostEnv }> {
  const env = await hostEnv($)
  return { mgr: new McpManager(hostIO($), env), env }
}

/** The environment values a config refers to, read through the engine. */
async function varsFor($: Engine, c: ServerConfig, env: HostEnv): Promise<Record<string, string | undefined>> {
  // The environment a hook's child process gets: what ${VAR} in a config expands from.
  const all = await $.process.hookEnv().catch(() => ({}) as Record<string, string>)
  return { ...all, HOME: env.home, USERPROFILE: env.home, __WORKSPACE__: env.workspace }
}

async function probe($: Engine, c: ServerConfig): Promise<ProbeResult> {
  const env = await hostEnv($)
  const vars = await varsFor($, c, env)
  if (transportOf(c) !== 'stdio') {
    return probeHttp(
      c,
      async (url, init) => {
        const res = await $.http.fetch(url, { method: init.method, headers: init.headers, body: init.body })
        return { status: res.status, headers: res.headers as Record<string, string>, text: res.text }
      },
      vars,
      Date.now,
    )
  }
  const started = Date.now()
  // The engine writes a process's input in one go, so every request goes at once.
  const session = new ProbeSession(true)
  const r = session.result
  const launch = resolveStdio(c, vars)
  if (launch.missing.length) r.log.push(`Unresolved variables: ${launch.missing.join(', ')}`)
  r.log.push(`$ ${[launch.command, ...launch.args].join(' ')}`)
  const argv = env.platform === 'win32' ? ['cmd.exe', '/d', '/c', launch.command, ...launch.args] : [launch.command, ...launch.args]
  const input = session.start().map(m => JSON.stringify(m)).join('\n') + '\n'
  try {
    const stream = $.process.spawn({ argv, cwd: launch.cwd ?? env.workspace, env: launch.env, input })
    const reader = new LineReader(
      m => void session.receive(m),
      line => r.log.push(line),
    )
    const readAll = (async () => {
      for await (const chunk of stream) {
        if (chunk.stream === 'stdout') reader.push(chunk.text)
        else for (const l of chunk.text.split(/\r?\n/)) if (l.trim()) r.log.push(l.trimEnd())
        if (session.done) break
      }
    })()
    const timedOut = await Promise.race([readAll.then(() => false), $.clock.sleep(30000).then(() => true)])
    if (timedOut) {
      session.fail('No answer within 30s.')
      void stream.return(undefined as never)
    }
    if (!session.done) session.fail(`Server exited before answering.${r.log.length > 1 ? ' See the log.' : ''}`)
  } catch (err) {
    session.fail(`Could not start "${launch.command}": ${err instanceof Error ? err.message : String(err)}`)
  }
  if (r.log.length > 200) r.log.splice(0, r.log.length - 200)
  r.durationMs = Date.now() - started
  return r
}

// ---------- actions ----------

const keyOf = (sourceId: string, name: string) => `${sourceId}|${name}`

async function reload($: Engine) {
  const { mgr } = await manager($)
  const sources = await mgr.list()
  await update($, sourcesA, () => sources)
  const live: Record<string, LiveTool[]> = {}
  for (const t of await $.tool.list()) {
    if (!t.mcp) continue
    const m = /^mcp__(.+?)__(.+)$/.exec(t.name)
    if (!m) continue
    const [, server, tool] = m
    if (server && tool) (live[server] = live[server] ?? []).push({ name: tool, description: t.description })
  }
  await update($, liveA, () => live)
}

async function say($: Engine, text: string, isError = false) {
  await setUi($, s => ({ ...s, message: { text, isError } }))
}

async function guarded($: Engine, fn: () => Promise<void>) {
  try {
    await fn()
  } catch (err) {
    await say($, err instanceof Error ? err.message : String(err), true)
  }
}

async function check($: Engine, s: ServerEntry) {
  const k = keyOf(s.sourceId, s.name)
  await setStatus($, st => ({ ...st, [k]: 'checking' }))
  const result = await probe($, s.config)
  await setStatus($, st => ({ ...st, [k]: result }))
}

const RELOAD_HINT = 'Claude Code loads MCP changes in a new session (or reconnect from /mcp).'

function emptyDraft(target: string): Draft {
  return { target, name: '', type: 'stdio', command: '', args: '', env: '', cwd: '', url: '', headers: '', json: '', mode: 'form' }
}

function draftFrom(name: string, c: ServerConfig, target: string): Draft {
  const t = transportOf(c)
  return {
    ...emptyDraft(target),
    name,
    type: t,
    command: String(c.command ?? ''),
    args: (c.args ?? []).join('\n'),
    env: Object.entries(c.env ?? {}).map(([k, v]) => `${k}=${v}`).join('\n'),
    cwd: String(c.cwd ?? ''),
    url: String(c.url ?? c.serverUrl ?? ''),
    headers: Object.entries(c.headers ?? {}).map(([k, v]) => `${k}: ${v}`).join('\n'),
    extra: c,
  }
}

const lines = (t: string) => t.split(/\r?\n/).map(s => s.trim()).filter(Boolean)
function pairs(t: string, sep: string): Record<string, string> {
  const out: Record<string, string> = {}
  for (const l of lines(t)) {
    const i = l.indexOf(sep)
    if (i <= 0) throw new Error(`"${l}" needs a ${sep === '=' ? 'KEY=value' : 'Name: value'} form.`)
    out[l.slice(0, i).trim()] = l.slice(i + 1).trim()
  }
  return out
}

function configFrom(d: Draft): ServerConfig {
  const base: ServerConfig = { ...(d.extra ?? {}) }
  for (const k of ['type', 'command', 'args', 'env', 'cwd', 'url', 'serverUrl', 'headers']) delete base[k]
  if (d.type === 'stdio') {
    const c: ServerConfig = { ...base, type: 'stdio', command: d.command.trim(), args: lines(d.args) }
    const env = pairs(d.env, '=')
    if (Object.keys(env).length) c.env = env
    if (d.cwd.trim()) c.cwd = d.cwd.trim()
    return c
  }
  const c: ServerConfig = { ...base, type: d.type, url: d.url.trim() }
  const h = pairs(d.headers, ':')
  if (Object.keys(h).length) c.headers = h
  return c
}

function defaultTarget(sources: SourceState[]): string {
  return (sources.find(s => s.id === 'claude-code:project') ?? sources.find(s => s.id === 'claude-code:user') ?? sources[0])?.id ?? 'claude-code:user'
}

async function searchRegistry($: Engine, query: string) {
  await update($, registryA, r => ({ ...r, query, isLoading: true, error: undefined }))
  try {
    if (!query.trim()) {
      await update($, registryA, r => ({ ...r, items: CATALOG, isCatalog: true, isLoading: false }))
      return
    }
    const res = await $.http.fetch(registrySearchUrl(query))
    if (!res.ok) throw new Error(`Registry answered HTTP ${res.status}`)
    const { items } = parseRegistry(JSON.parse(res.text))
    await update($, registryA, r => ({ ...r, items, isCatalog: false, isLoading: false }))
  } catch (err) {
    await update($, registryA, r => ({ ...r, isLoading: false, error: `Could not reach the MCP Registry: ${err instanceof Error ? err.message : String(err)}` }))
  }
}

// ---------- drawing ----------

const cut = (s: string, n: number) => (s.length > n ? s.slice(0, Math.max(1, n - 1)) + '…' : s)
const plural = (n: number, one: string) => `${n} ${one}${n === 1 ? '' : 's'}`

export const register: Register = on => {
  on('session.start', async ($, e, next) => {
    await $.command.register({ name: 'mcp-manager', description: 'Open MCP Manager: add, edit, switch and check MCP servers' })
    return next(e)
  })

  on('command.run', { command: 'mcp-manager' }, async $ => {
    await reload($)
    await $.ui.open({ id: PANE, title: TITLE })
    return { text: 'MCP Manager opened.' }
  })

  on('ui.render', { component: 'Pane', requestId: PANE }, async ($, e) => {
    const { Box, Text, Button, Input, Select, Link } = $.ui.resolve(e)
    const cols = Math.max(30, e.props?.bodyColumns ?? e.viewport?.columns ?? 60)
    const ui = await read($, uiA)
    const sources = await read($, sourcesA)
    const status = await read($, statusA)
    const live = await read($, liveA)

    const allTargets = sources.map(s => ({ value: s.id, label: `${CLIENT_LABELS[s.client]} · ${s.label}` }))
    const message = ui.message ? (
      <Box flexDirection="row" justifyContent="space-between" gap={1}>
        <Text color={ui.message.isError ? 'error' : 'success'}>{ui.message.text}</Text>
        <Button key="dismiss-msg" label="Dismiss" plain onPress={() => setUi($, s => ({ ...s, message: undefined }))} />
      </Box>
    ) : null

    const nav = (
      <Box flexDirection="row" gap={1}>
        <Button key="nav-list" label="Installed" variant={ui.view === 'list' ? 'primary' : 'secondary'} onPress={() => setUi($, s => ({ ...s, view: 'list' }))} />
        <Button key="nav-browse" label="Browse" variant={ui.view === 'browse' ? 'primary' : 'secondary'} onPress={async () => {
          await setUi($, s => ({ ...s, view: 'browse' }))
          const r = await read($, registryA)
          if (!r.items.length) await searchRegistry($, '')
        }} />
        <Button key="nav-add" label="Add server" variant={ui.view === 'form' ? 'primary' : 'secondary'} onPress={() => setUi($, s => ({ ...s, view: 'form', draft: emptyDraft(defaultTarget(sources)) }))} />
      </Box>
    )

    // ----- form -----
    if (ui.view === 'form' && ui.draft) {
      const d = ui.draft
      const set = (patch: Partial<Draft>) => setUi($, s => ({ ...s, draft: s.draft ? { ...s.draft, ...patch } : s.draft }))
      const save = async () =>
        guarded($, async () => {
          const cur = (await read($, uiA)).draft!
          const { mgr } = await manager($)
          let added: string[]
          if (cur.mode === 'json') added = await mgr.importJson(cur.target, cur.json)
          else {
            await mgr.save(cur.target, cur.name.trim(), configFrom(cur), cur.previousName)
            added = [cur.name.trim()]
          }
          await reload($)
          const where = allTargets.find(t => t.value === cur.target)?.label ?? cur.target
          await setUi($, s => ({ ...s, view: 'list', draft: undefined, expanded: [...new Set([...s.expanded, ...added.map(n => keyOf(cur.target, n))])], message: { text: `Saved ${added.join(', ')} to ${where}. ${cur.target.startsWith('claude-code') ? RELOAD_HINT : ''}` } }))
        })
      return (
        <Box flexDirection="column" gap={1}>
          {nav}
          <Text bold>{d.previousName ? `Edit ${d.previousName}` : 'Add MCP server'}</Text>
          {d.hint ? <Text dimColor>{d.hint}</Text> : null}
          {!d.previousName ? (
            <Select key="f-mode" label="Input" value={d.mode} options={[{ value: 'form', label: 'Form' }, { value: 'json', label: 'Paste JSON' }]} onSelect={v => set({ mode: v as Draft['mode'] })} />
          ) : null}
          <Select key="f-target" label="Save to" value={d.target} options={allTargets} onSelect={v => set({ target: v })} />
          {d.mode === 'json' ? (
            <Input key="f-json" label="JSON" rows={8} value={d.json} placeholder='{ "mcpServers": { "name": { "command": "npx", "args": ["-y", "pkg"] } } }' onInput={v => set({ json: v })} onSubmit={save} />
          ) : (
            <Box flexDirection="column" gap={1}>
              <Input key="f-name" label="Name" value={d.name} placeholder="my-server" autoFocus onInput={v => set({ name: v })} onSubmit={v => set({ name: v })} />
              <Select key="f-type" label="Type" value={d.type} options={[{ value: 'stdio', label: 'Local (stdio)' }, { value: 'http', label: 'Remote (HTTP)' }, { value: 'sse', label: 'Remote (SSE)' }]} onSelect={v => set({ type: v as Draft['type'] })} />
              {d.type === 'stdio' ? (
                <Box flexDirection="column" gap={1}>
                  <Input key="f-command" label="Command" value={d.command} placeholder="npx" onInput={v => set({ command: v })} onSubmit={v => set({ command: v })} />
                  <Input key="f-args" label="Arguments (one per line)" rows={3} value={d.args} placeholder="-y" onInput={v => set({ args: v })} onSubmit={v => set({ args: v })} />
                  <Input key="f-env" label="Environment (KEY=value per line)" rows={3} value={d.env} placeholder="API_KEY=${env:MY_KEY}" onInput={v => set({ env: v })} onSubmit={v => set({ env: v })} />
                  <Input key="f-cwd" label="Working directory (optional)" value={d.cwd} onInput={v => set({ cwd: v })} onSubmit={v => set({ cwd: v })} />
                </Box>
              ) : (
                <Box flexDirection="column" gap={1}>
                  <Input key="f-url" label="URL" value={d.url} placeholder="https://example.com/mcp" onInput={v => set({ url: v })} onSubmit={v => set({ url: v })} />
                  <Input key="f-headers" label="Headers (Name: value per line)" rows={3} value={d.headers} placeholder="Authorization: Bearer ${env:TOKEN}" onInput={v => set({ headers: v })} onSubmit={v => set({ headers: v })} />
                </Box>
              )}
            </Box>
          )}
          {message}
          <Box flexDirection="row" gap={1}>
            <Button key="f-cancel" label="Cancel" onPress={() => setUi($, s => ({ ...s, view: 'list', draft: undefined, message: undefined }))} />
            <Button key="f-save" label={d.mode === 'json' ? 'Import' : 'Save'} variant="primary" onPress={save} />
          </Box>
          <Text dimColor>{cut('Tip: write secrets as ${env:NAME} so they stay out of the file.', cols)}</Text>
        </Box>
      )
    }

    // ----- browse -----
    if (ui.view === 'browse') {
      const reg = await read($, registryA)
      const install = (it: RegistryItem, i: number) => async () => {
        const opt = it.options[i]
        if (!opt) return
        const d = draftFrom(suggestName(it), opt.config, defaultTarget(sources))
        if (opt.inputs.length) d.hint = `Fill in: ${opt.inputs.map(x => `${x.name}${x.isRequired ? '' : ' (optional)'}${x.description ? ` – ${x.description}` : ''}`).join('; ')}`
        await setUi($, s => ({ ...s, view: 'form', draft: d }))
      }
      return (
        <Box flexDirection="column" gap={1}>
          {nav}
          <Input key="reg-q" label="Search" value={reg.query} placeholder="Search the MCP Registry, then Enter" submitLabel="search" onSubmit={q => searchRegistry($, q)} />
          <Text bold>{reg.isCatalog ? 'Popular servers' : `Results for "${reg.query}"`}</Text>
          {reg.isLoading ? <Text dimColor>Loading…</Text> : null}
          {reg.error ? <Text color="error">{reg.error}</Text> : null}
          {!reg.isLoading && !reg.items.length ? <Text dimColor>No servers found.</Text> : null}
          {reg.items.slice(0, 40).map(it => (
            <Box key={`reg-${it.id}`} flexDirection="column" borderStyle="round" paddingX={1}>
              <Box flexDirection="row" justifyContent="space-between" gap={1}>
                <Text bold>{cut(it.title, cols - 16)}</Text>
                {it.version ? <Text dimColor>v{it.version}</Text> : null}
              </Box>
              <Text dimColor>{cut(it.description || 'No description.', cols * 2)}</Text>
              {it.options.map((o, i) => (
                <Box key={`reg-${it.id}-${i}`} flexDirection="row" justifyContent="space-between" gap={1}>
                  <Text dimColor>{cut(o.label, cols - 14)}</Text>
                  <Button key={`install-${it.id}-${i}`} label="Install" variant="primary" onPress={install(it, i)} />
                </Box>
              ))}
              {it.repository ? <Link href={it.repository}>{cut(it.repository, cols - 4)}</Link> : null}
            </Box>
          ))}
        </Box>
      )
    }

    // ----- installed list -----
    const counts: Record<string, number> = {}
    for (const s of sources) counts[s.client] = (counts[s.client] ?? 0) + s.servers.length
    const total = Object.values(counts).reduce((a, b) => a + b, 0)
    const clientIds = Object.keys(CLIENT_LABELS).filter(c => sources.some(s => s.client === c))
    const filterOptions = [{ value: 'all', label: `All clients (${total})` }, ...clientIds.map(c => ({ value: c, label: `${CLIENT_LABELS[c as keyof typeof CLIENT_LABELS]} (${counts[c] ?? 0})` }))]
    const shown = sources.filter(s => (ui.filter === 'all' || s.client === ui.filter) && (s.servers.length || s.error))

    const row = (src: SourceState, s: ServerEntry) => {
      const k = keyOf(s.sourceId, s.name)
      const st = status[k]
      const liveTools = src.client === 'claude-code' && s.enabled ? live[toolRuleName(s.name).slice(5)] : undefined
      const probed = st && st !== 'checking' ? st : undefined
      const isUp = !!liveTools?.length || !!probed?.ok
      const dot = !s.enabled ? '○' : '●'
      const dotColor = !s.enabled ? 'inactive' : st === 'checking' ? 'warning' : isUp ? 'success' : probed && !probed.ok ? 'error' : 'inactive'
      const tools: LiveTool[] = liveTools ?? probed?.tools ?? []
      const allTools = [...tools, ...s.disabledTools.filter(t => !tools.some(x => x.name === t)).map((name): LiveTool => ({ name }))]
      const isOpen = ui.expanded.includes(k)
      const summary = s.config.command ? [s.config.command, ...(s.config.args ?? [])].join(' ') : String(s.config.url ?? s.config.serverUrl ?? '')
      const stateText = !s.enabled ? 'off' : st === 'checking' ? 'checking…' : liveTools?.length ? `connected · ${plural(liveTools.length, 'tool')}` : probed ? (probed.ok ? `ok · ${plural(probed.tools.length, 'tool')}` : 'error') : 'not checked'
      const toggleOpen = () => setUi($, u => ({ ...u, expanded: isOpen ? u.expanded.filter(x => x !== k) : [...u.expanded, k] }))

      return (
        <Box key={`row-${k}`} flexDirection="column">
          <Box flexDirection="row" justifyContent="space-between" gap={1}>
            <Box flexDirection="row" gap={1} flexShrink={1}>
              <Text color={dotColor}>{dot}</Text>
              <Button key={`open-${k}`} label={`${isOpen ? '▾' : '▸'} ${cut(s.name, cols - 34)}`} plain onPress={toggleOpen} />
              <Text dimColor>{s.transport} · {stateText}</Text>
            </Box>
            <Button key={`toggle-${k}`} label={s.enabled ? 'On' : 'Off'} variant={s.enabled ? 'primary' : 'secondary'} onPress={() =>
              guarded($, async () => {
                const { mgr } = await manager($)
                await mgr.setEnabled(s.sourceId, s.name, !s.enabled)
                await reload($)
                if (src.client === 'claude-code') await say($, `${s.name} switched ${s.enabled ? 'off' : 'on'}. ${RELOAD_HINT}`)
              })
            } />
          </Box>
          <Text dimColor>{'   ' + cut(summary, cols - 4)}</Text>
          {isOpen ? (
            <Box flexDirection="column" paddingLeft={3} gap={1}>
              {probed && !probed.ok ? <Text color="error">{probed.error ?? 'Failed'}</Text> : null}
              {probed?.ok && probed.serverName ? <Text dimColor>Server {probed.serverName} {probed.serverVersion ?? ''} · {probed.durationMs} ms</Text> : null}
              {!s.enabled ? <Text dimColor>Switched off: MCP Manager keeps its definition until you switch it on.</Text> : null}
              <Box flexDirection="row" gap={1}>
                {s.enabled ? <Button key={`check-${k}`} label={st === 'checking' ? 'Checking…' : 'Check'} onPress={() => check($, s)} /> : null}
                <Button key={`edit-${k}`} label="Edit" onPress={() => setUi($, u => ({ ...u, view: 'form', draft: { ...draftFrom(s.name, s.config, s.sourceId), previousName: s.name } }))} />
                <Button key={`copy-${k}`} label="Copy to…" onPress={() => setUi($, u => ({ ...u, copyFrom: u.copyFrom === k ? undefined : k }))} />
                <Button key={`remove-${k}`} label={ui.confirmRemove === k ? 'Confirm remove' : 'Remove'} onPress={() =>
                  ui.confirmRemove === k
                    ? guarded($, async () => {
                        const { mgr } = await manager($)
                        await mgr.remove(s.sourceId, s.name)
                        await setUi($, u => ({ ...u, confirmRemove: undefined, message: { text: `Removed ${s.name} from ${src.label}.` } }))
                        await reload($)
                      })
                    : setUi($, u => ({ ...u, confirmRemove: k }))
                } />
              </Box>
              {ui.copyFrom === k ? (
                <Select key={`copyto-${k}`} label="Copy to" options={allTargets.filter(t => t.value !== s.sourceId)} onSelect={target =>
                  guarded($, async () => {
                    const { mgr } = await manager($)
                    await mgr.copy(s.sourceId, s.name, target)
                    await reload($)
                    await setUi($, u => ({ ...u, copyFrom: undefined, message: { text: `Copied ${s.name} to ${allTargets.find(t => t.value === target)?.label}.` } }))
                  })
                } />
              ) : null}
              {allTools.length ? <Text bold>Tools ({allTools.length})</Text> : null}
              {allTools.map(t => {
                const isOff = s.disabledTools.includes(t.name)
                return (
                  <Box key={`tool-${k}-${t.name}`} flexDirection="row" justifyContent="space-between" gap={1}>
                    <Text dimColor={isOff}>{cut(t.name, cols - 14)}{t.description ? <Text dimColor> {cut(t.description, Math.max(0, cols - 20 - t.name.length))}</Text> : null}</Text>
                    {src.supportsToolToggle ? (
                      <Button key={`tt-${k}-${t.name}`} label={isOff ? 'Off' : 'On'} variant={isOff ? 'secondary' : 'primary'} onPress={() =>
                        guarded($, async () => {
                          const { mgr } = await manager($)
                          await mgr.setToolEnabled(s.sourceId, s.name, t.name, isOff)
                          await reload($)
                        })
                      } />
                    ) : null}
                  </Box>
                )
              })}
              {probed?.resources.length ? <Text dimColor>Resources: {probed.resources.length} · Prompts: {probed.prompts.length}</Text> : null}
              {probed && !probed.ok && probed.log.length ? <Text dimColor>{probed.log.slice(-8).map(l => cut(l, cols - 4)).join('\n')}</Text> : null}
            </Box>
          ) : null}
        </Box>
      )
    }

    return (
      <Box flexDirection="column" gap={1}>
        {nav}
        <Box flexDirection="row" justifyContent="space-between" gap={1}>
          <Select key="filter" label="Show" value={ui.filter} options={filterOptions} onSelect={v => setUi($, s => ({ ...s, filter: v }))} />
          <Box flexDirection="row" gap={1}>
            <Button key="check-all" label="Check all" onPress={async () => {
              for (const src of await read($, sourcesA)) for (const s of src.servers) if (s.enabled) await check($, s)
            }} />
            <Button key="reload" label="Reload" onPress={() => reload($)} />
          </Box>
        </Box>
        {message}
        {!shown.length ? <Text dimColor>No MCP servers here yet. Use Add server or Browse.</Text> : null}
        {shown.map(src => (
          <Box key={`src-${src.id}`} flexDirection="column" borderStyle="round" paddingX={1}>
            <Box flexDirection="row" justifyContent="space-between" gap={1}>
              <Text bold>{CLIENT_LABELS[src.client]} · {src.label}</Text>
              <Link href={`file:///${src.path.replace(/^\//, '')}`}>Open file</Link>
            </Box>
            {src.error ? <Text color="error">{cut(src.error, cols * 2)}</Text> : null}
            {src.servers.map(s => row(src, s))}
          </Box>
        ))}
      </Box>
    )
  })
}

