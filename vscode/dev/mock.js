// Fake extension host for the browser preview. ?theme=light|dark&mode=sidebar|panel
;(function () {
  const q = new URLSearchParams(location.search)
  document.body.classList.add(q.get('theme') || 'dark', 'mode-' + (q.get('mode') || 'panel'))
  const sources = [
    { id: 'claude-code:user', client: 'claude-code', scope: 'user', label: 'User (all projects)', path: 'C:/Users/me/.claude.json', keyPath: ['mcpServers'], supportsToolToggle: true, exists: true,
      servers: [
        { name: 'chrome-devtools', sourceId: 'claude-code:user', enabled: true, transport: 'stdio', disabledTools: ['performance_start_trace'], config: { type: 'stdio', command: 'npx', args: ['-y', 'chrome-devtools-mcp@latest'] } },
        { name: 'context7', sourceId: 'claude-code:user', enabled: true, transport: 'http', disabledTools: [], config: { type: 'http', url: 'https://mcp.context7.com/mcp', headers: { CONTEXT7_API_KEY: '${env:C7}' } } },
        { name: 'dart', sourceId: 'claude-code:user', enabled: false, transport: 'stdio', disabledTools: [], config: { type: 'stdio', command: 'dart', args: ['mcp-server'] } },
      ] },
    { id: 'claude-code:project', client: 'claude-code', scope: 'project', label: 'Project (.mcp.json, shared)', path: 'E:/Projects/app/.mcp.json', keyPath: ['mcpServers'], supportsToolToggle: true, exists: true,
      servers: [{ name: 'a-server-with-a-really-long-name-for-testing', sourceId: 'claude-code:project', enabled: true, transport: 'stdio', disabledTools: [], config: { command: 'node', args: ['C:/very/long/path/to/some/server/build/index.js', '--port', '8080'] } }] },
    { id: 'vscode:user', client: 'vscode', scope: 'user', label: 'User (all workspaces)', path: 'C:/Users/me/AppData/Roaming/Code/User/mcp.json', keyPath: ['servers'], supportsToolToggle: false, exists: true,
      servers: [{ name: 'github', sourceId: 'vscode:user', enabled: true, transport: 'http', disabledTools: [], config: { type: 'http', url: 'https://api.githubcopilot.com/mcp/' } }] },
    { id: 'cursor:user', client: 'cursor', scope: 'user', label: 'Global (~/.cursor)', path: 'C:/Users/me/.cursor/mcp.json', keyPath: ['mcpServers'], supportsToolToggle: false, exists: false, servers: [] },
    { id: 'claude-desktop:user', client: 'claude-desktop', scope: 'user', label: 'Claude Desktop app', path: 'C:/Users/me/AppData/Roaming/Claude/claude_desktop_config.json', keyPath: ['mcpServers'], supportsToolToggle: false, exists: false, servers: [] },
  ]
  const K = (s, n) => s + '\u0000' + n
  const status = {
    [K('claude-code:user', 'chrome-devtools')]: { ok: true, durationMs: 1840, serverName: 'chrome_devtools', serverVersion: '0.9.0', tools: [
      { name: 'click', description: 'Clicks on the provided element' }, { name: 'navigate_page', description: 'Navigates the currently selected page to a URL.' },
      { name: 'performance_start_trace', description: 'Starts a performance trace recording on the selected page.' }, { name: 'take_screenshot', description: 'Take a screenshot of the page or element.' }],
      resources: [], prompts: [], log: ['$ npx -y chrome-devtools-mcp@latest', 'chrome-devtools-mcp exposes content of the browser instance to the MCP clients'] },
    [K('claude-code:user', 'context7')]: { ok: false, durationMs: 420, tools: [], resources: [], prompts: [], error: 'Server needs authorization (HTTP 401). Sign in from the client (e.g. /mcp in Claude Code) or add an Authorization header.', log: ['POST initialize -> 401'] },
    [K('vscode:user', 'github')]: 'checking',
  }
  const clients = { 'claude-code': 'Claude Code', 'claude-desktop': 'Claude Desktop', vscode: 'VS Code', cursor: 'Cursor', windsurf: 'Windsurf' }
  const registry = [
    { id: '1', name: 'github', title: 'GitHub', description: 'Repos, issues, pull requests and Actions through the hosted MCP server.', options: [{ label: 'remote · api.githubcopilot.com', config: { type: 'http', url: 'https://api.githubcopilot.com/mcp/' }, inputs: [] }], repository: 'https://github.com/github/github-mcp-server' },
    { id: '2', name: 'playwright', title: 'Playwright', description: 'Drive a real browser: navigate, click, fill forms, take snapshots.', options: [{ label: 'npm · @playwright/mcp', config: { command: 'npx', args: ['-y', '@playwright/mcp@latest'] }, inputs: [] }] },
    { id: '3', name: 'io.github.x/weather', title: 'Weather', version: '1.2.0', description: 'Forecasts.', options: [{ label: 'remote · w.x/mcp', config: { type: 'http', url: 'https://w.x/mcp' }, inputs: [] }, { label: 'npm · @x/weather', config: { command: 'npx', args: ['-y', '@x/weather'], env: { API_KEY: '' } }, inputs: [{ name: 'API_KEY', isRequired: true, kind: 'env', description: 'Your weather API key' }] }] },
  ]
  const post = m => setTimeout(() => window.postMessage(m, '*'), 10)
  let state = q.get('expand') ? { expanded: [K('claude-code:user', 'chrome-devtools'), K('claude-code:user', 'context7')] } : {}
  window.__mockVsCode = {
    getState: () => state,
    setState: s => (state = s),
    postMessage(m) {
      if (m.type === 'ready' || m.type === 'refresh') post({ type: 'state', sources, status, clients, workspace: 'E:/Projects/app' })
      else if (m.type === 'registry') post({ type: 'reply', id: m.id, ok: true, value: { catalog: true, items: registry } })
      else if (m.id) post({ type: 'reply', id: m.id, ok: true })
    },
  }
})()
