import assert from 'node:assert/strict'
import { promises as fs } from 'node:fs'
import { createServer } from 'node:http'
import * as os from 'node:os'
import * as path from 'node:path'
import { test } from 'node:test'
import { fileURLToPath } from 'node:url'

import { nodeIO, probe } from '../node/nodeHost'
import { McpManager, adaptConfig, expandVars, parseJsonc, parseRegistry, validateConfig } from '../src/index'
import type { HostEnv } from '../src/index'

const here = path.dirname(fileURLToPath(import.meta.url))
const fixture = path.join(here, 'fixture-server.mjs').replace(/\\/g, '/')

async function sandbox(): Promise<{ env: HostEnv; mgr: McpManager; root: string }> {
  const root = (await fs.mkdtemp(path.join(os.tmpdir(), 'mcpm-'))).replace(/\\/g, '/')
  const env: HostEnv = { home: `${root}/home`, appData: `${root}/home/AppData/Roaming`, platform: 'win32', workspace: `${root}/ws` }
  await fs.mkdir(`${root}/ws`, { recursive: true })
  return { env, mgr: new McpManager(nodeIO, env), root }
}

const readJson = async (p: string) => JSON.parse(await fs.readFile(p, 'utf8'))

test('parseJsonc handles comments, trailing commas and strings with slashes', () => {
  const v = parseJsonc('{ // c\n "url": "http://x/y", /* b */ "a": [1,2,], }') as any
  assert.equal(v.url, 'http://x/y')
  assert.deepEqual(v.a, [1, 2])
})

test('save, list, rename and remove across sources', async () => {
  const { env, mgr } = await sandbox()
  await mgr.save('claude-code:user', 'echo', { command: 'node', args: ['x.js'] })
  await mgr.save('claude-code:local', 'web', { url: 'https://example.com/mcp' })
  await mgr.save('vscode:project', 'echo2', { command: 'node' })
  const claude = await readJson(`${env.home}/.claude.json`)
  assert.equal(claude.mcpServers.echo.type, 'stdio')
  assert.equal(claude.projects[env.workspace!].mcpServers.web.type, 'http')
  const vs = await readJson(`${env.workspace}/.vscode/mcp.json`)
  assert.equal(vs.servers.echo2.command, 'node')

  await mgr.save('claude-code:user', 'echo-renamed', { command: 'node', args: ['y.js'] }, 'echo')
  const list = await mgr.list()
  const user = list.find(s => s.id === 'claude-code:user')!
  assert.deepEqual(user.servers.map(s => s.name), ['echo-renamed'])
  await assert.rejects(mgr.save('claude-code:user', 'echo-renamed', { command: 'x' }), /already exists/)

  await mgr.remove('claude-code:user', 'echo-renamed')
  assert.equal((await mgr.list()).find(s => s.id === 'claude-code:user')!.servers.length, 0)
})

test('disable moves a server to the stash and enable restores it', async () => {
  const { env, mgr } = await sandbox()
  await fs.mkdir(`${env.home}/.cursor`, { recursive: true })
  await fs.writeFile(`${env.home}/.cursor/mcp.json`, JSON.stringify({ mcpServers: { a: { command: 'a', env: { K: 'v' } } } }))
  await mgr.setEnabled('cursor:user', 'a', false)
  assert.deepEqual((await readJson(`${env.home}/.cursor/mcp.json`)).mcpServers, {})
  let a = (await mgr.list()).find(s => s.id === 'cursor:user')!.servers[0]
  assert.equal(a.enabled, false)
  // Editing while off keeps it off.
  await mgr.save('cursor:user', 'a', { command: 'a2' }, 'a')
  await mgr.setEnabled('cursor:user', 'a', true)
  assert.equal((await readJson(`${env.home}/.cursor/mcp.json`)).mcpServers.a.command, 'a2')
  a = (await mgr.list()).find(s => s.id === 'cursor:user')!.servers[0]
  assert.equal(a.enabled, true)
})

test('per-tool toggle writes Claude Code deny rules', async () => {
  const { env, mgr } = await sandbox()
  await mgr.save('claude-code:user', 'my.server', { command: 'x' })
  await mgr.setToolEnabled('claude-code:user', 'my.server', 'delete_all', false)
  const s = await readJson(`${env.home}/.claude/settings.json`)
  assert.deepEqual(s.permissions.deny, ['mcp__my_server__delete_all'])
  const e = (await mgr.list()).find(x => x.id === 'claude-code:user')!.servers[0]
  assert.deepEqual(e.disabledTools, ['delete_all'])
  await mgr.setToolEnabled('claude-code:user', 'my.server', 'delete_all', true)
  assert.deepEqual((await readJson(`${env.home}/.claude/settings.json`)).permissions.deny, [])
  await assert.rejects(mgr.setToolEnabled('cursor:user', 'x', 'y', false), /no per-tool/)
})

test('copy adapts shape and import accepts pasted JSON', async () => {
  const { env, mgr } = await sandbox()
  await mgr.save('vscode:user', 'remote', { type: 'http', url: 'https://x.dev/mcp' })
  await mgr.copy('vscode:user', 'remote', 'windsurf:user')
  const w = await readJson(`${env.home}/.codeium/windsurf/mcp_config.json`)
  assert.deepEqual(w.mcpServers.remote, { serverUrl: 'https://x.dev/mcp' })
  const added = await mgr.importJson('cursor:project', '{ "mcpServers": { "p1": { "command": "npx", "args": ["-y", "p1"] }, "p2": { "url": "https://p2" } } }')
  assert.deepEqual(added, ['p1', 'p2'])
  await assert.rejects(mgr.importJson('cursor:project', '{ "command": "x" }'), /with its name/)
})

test('validation and adaptation rules', () => {
  assert.match(validateConfig('bad name', { command: 'x' }).join(), /letters/)
  assert.match(validateConfig('a', { type: 'http', url: 'ftp://x' }).join(), /http/)
  assert.match(validateConfig('a', { url: 'https://x' }, 'claude-desktop').join(), /stdio/)
  assert.deepEqual(adaptConfig({ type: 'stdio', command: 'x', url: 'y', env: {} }, 'cursor'), { command: 'x' })
})

test('expandVars resolves env, defaults and reports missing', () => {
  const missing = new Set<string>()
  assert.equal(expandVars('${A}-${env:B}-${C:-dflt}-${input:tok}', { A: '1', B: '2' }, missing), '1-2-dflt-${input:tok}')
  assert.deepEqual([...missing], ['input:tok'])
})

test('probe a real stdio server lists tools and resources', async () => {
  const r = await probe({ command: process.execPath, args: [fixture] })
  assert.equal(r.ok, true, r.error)
  assert.equal(r.serverName, 'fixture')
  assert.deepEqual(r.tools.map(t => t.name), ['echo', 'add'])
  assert.equal(r.resources.length, 1)
  assert.ok(r.log.some(l => l.includes('fixture server starting')))
})

test('probe reports a command that does not exist', async () => {
  const r = await probe({ command: 'definitely-not-a-command-xyz' })
  assert.equal(r.ok, false)
  assert.ok(r.error)
})

test('probe a Streamable HTTP server with SSE replies and a session id', async () => {
  const srv = createServer((req, res) => {
    let body = ''
    req.on('data', c => (body += c))
    req.on('end', () => {
      const m = JSON.parse(body)
      if (m.id === undefined) return res.writeHead(202).end()
      const result = m.method === 'initialize' ? { protocolVersion: '2025-06-18', serverInfo: { name: 'http-fixture', version: '9' }, capabilities: {} } : m.method === 'tools/list' ? { tools: [{ name: 'ping' }] } : m.method === 'resources/list' ? { resources: [] } : { prompts: [{ name: 'p' }] }
      if (m.method !== 'initialize') assert.equal(req.headers['mcp-session-id'], 'sess-1')
      res.writeHead(200, { 'content-type': 'text/event-stream', 'mcp-session-id': 'sess-1' })
      res.end(`event: message\ndata: ${JSON.stringify({ jsonrpc: '2.0', id: m.id, result })}\n\n`)
    })
  })
  await new Promise<void>(r => srv.listen(0, r))
  const port = (srv.address() as any).port
  try {
    const r = await probe({ type: 'http', url: `http://127.0.0.1:${port}/mcp` })
    assert.equal(r.ok, true, r.error)
    assert.equal(r.serverName, 'http-fixture')
    assert.deepEqual(r.tools.map(t => t.name), ['ping'])
    assert.deepEqual(r.prompts.map(p => p.name), ['p'])
  } finally {
    srv.close()
  }
})

test('parseRegistry turns packages and remotes into configs', () => {
  const { items, nextCursor } = parseRegistry({
    servers: [
      { server: { name: 'io.github.x/weather', version: '1.0.0', description: 'd', packages: [{ registryType: 'npm', identifier: '@x/weather', version: '1.0.0', transport: { type: 'stdio' }, environmentVariables: [{ name: 'API_KEY', isRequired: true, isSecret: true }] }], remotes: [{ type: 'streamable-http', url: 'https://w.x/mcp' }] } },
      { server: { name: 'empty', version: '1' } },
    ],
    metadata: { nextCursor: 'c1' },
  })
  assert.equal(items.length, 1)
  assert.equal(nextCursor, 'c1')
  assert.deepEqual(items[0].options[0].config, { type: 'http', url: 'https://w.x/mcp' })
  assert.deepEqual(items[0].options[1].config, { type: 'stdio', command: 'npx', args: ['-y', '@x/weather@1.0.0'], env: { API_KEY: '' } })
})
