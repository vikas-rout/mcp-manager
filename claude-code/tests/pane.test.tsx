import { expect, test } from 'claude-code/testing'

const PANE = {
  plugin: 'mcp-manager',
  component: 'Pane',
  requestId: 'mcp-manager',
  props: { title: 'MCP Manager', isFocused: true, bodyColumns: 70, placement: 'dock', scroll: { offset: 0, bodyRows: 40 }, view: {} },
} as const

const HOME = 'C:/Users/test'
const WS = 'E:/proj'

/** A tiny in-memory file system and environment standing for the engine. */
function fakeHost(on: any, files: Record<string, string>) {
  // The engine hands paths over in the platform's own spelling.
  const n = (p: string) => p.split('\\').join('/')
  on('fs.exists', (_: unknown, e: { path: string }) => ({ value: n(e.path) in files }))
  on('fs.read', (_: unknown, e: { path: string }) => (n(e.path) in files ?{ value: files[n(e.path)] } : { deny: 'ENOENT' }))
  on('fs.write', (_: unknown, e: { path: string; text: string }) => {
    files[n(e.path)] = e.text
    return { value: undefined }
  })
  on('env.get', (_: unknown, e: { name: string }) => ({ value: ({ OS: 'Windows_NT', USERPROFILE: HOME, APPDATA: `${HOME}/AppData/Roaming` } as Record<string, string>)[e.name] }))
  on('session.root', () => ({ value: WS }))
  on('session.cwd', () => ({ value: WS }))
  on('tool.list', () => ({ value: [{ name: 'mcp__echo__say', description: 'Say it', mcp: true }, { name: 'Bash', description: 'Shell', mcp: false }] }))
  on('command.register', () => ({ value: { command: 'mcp-manager' } }))
  on('ui.open', () => ({ value: { isPlaced: true } }))
  on('session.start', (_: unknown, e: { cwd: string }) => ({ cwd: e.cwd }))
  return files
}

test('the pane lists servers from every client, on every surface', async ($, on) => {
  fakeHost(on, {
    [`${HOME}/.claude.json`]: JSON.stringify({ mcpServers: { echo: { type: 'stdio', command: 'node', args: ['echo.js'] } } }),
    [`${WS}/.vscode/mcp.json`]: '{ // comment\n "servers": { "web": { "type": "http", "url": "https://x.dev/mcp" } } }',
  })
  await $.session.start({ cwd: WS, surface: 'desktop', isInteractive: true })
  await $.command.run({ command: 'mcp-manager', args: '' })

  for (const surface of ['terminal', 'desktop', 'vscode', 'mobile'] as const) {
    const ui = await $.ui.mount({ ...PANE, surface })
    expect(await ui.find({ type: 'Text', text: /Claude Code · User/ })).toBeDefined()
    expect(await ui.find({ type: 'Text', text: /VS Code · Workspace/ })).toBeDefined()
    // The Claude Code server is connected in this session: its tools come from the engine.
    expect(await ui.find({ type: 'Text', text: /connected · 1 tool/ })).toBeDefined()
    await ui.unmount()
  }
})

test('switching a server off moves it to the stash', async ($, on) => {
  const files = fakeHost(on, {
    [`${HOME}/.claude.json`]: JSON.stringify({ mcpServers: { echo: { type: 'stdio', command: 'node' } } }),
  })
  await $.session.start({ cwd: WS, surface: 'desktop', isInteractive: true })
  await $.command.run({ command: 'mcp-manager', args: '' })
  const ui = await $.ui.mount({ ...PANE, surface: 'desktop' })
  await ui.press({ key: 'toggle-claude-code:user|echo' })
  expect(JSON.parse(files[`${HOME}/.claude.json`]!).mcpServers.echo).toBeUndefined()
  expect(JSON.parse(files[`${HOME}/.mcp-manager/disabled.json`]!)[`${HOME}/.claude.json#mcpServers`].echo.command).toBe('node')
  expect(await ui.find({ type: 'Text', text: /switched off/ })).toBeDefined()
  await ui.unmount()
})

test('the add form saves a server to the chosen config', async ($, on) => {
  const files = fakeHost(on, {})
  await $.session.start({ cwd: WS, surface: 'desktop', isInteractive: true })
  await $.command.run({ command: 'mcp-manager', args: '' })
  const ui = await $.ui.mount({ ...PANE, surface: 'desktop' })
  await ui.press({ key: 'nav-add' })
  await ui.input({ key: 'f-name', text: 'memory' })
  await ui.input({ key: 'f-command', text: 'npx' })
  await ui.input({ key: 'f-args', text: '-y\n@modelcontextprotocol/server-memory' })
  await ui.press({ key: 'f-save' })
  const saved = JSON.parse(files[`${WS}/.mcp.json`]!)
  expect(saved.mcpServers.memory).toEqual({ type: 'stdio', command: 'npx', args: ['-y', '@modelcontextprotocol/server-memory'] })
  expect(await ui.find({ type: 'Text', text: /Saved memory/ })).toBeDefined()
  await ui.unmount()
})
