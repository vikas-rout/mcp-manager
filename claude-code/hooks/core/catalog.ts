// A short list of well-known servers shown before the person searches the registry.
import type { RegistryItem } from './registry'

const item = (name: string, title: string, description: string, label: string, config: RegistryItem['options'][number]['config'], inputs: RegistryItem['options'][number]['inputs'] = [], repository?: string): RegistryItem => ({
  id: `catalog:${name}`,
  name,
  title,
  description,
  repository,
  options: [{ label, config, inputs }],
})

export const CATALOG: RegistryItem[] = [
  item('github', 'GitHub', 'Repos, issues, pull requests and Actions through GitHub\'s hosted MCP server.', 'remote · api.githubcopilot.com', { type: 'http', url: 'https://api.githubcopilot.com/mcp/', headers: { Authorization: 'Bearer ${GITHUB_TOKEN}' } }, [{ name: 'Authorization', kind: 'header', isSecret: true, isRequired: true, default: 'Bearer ${GITHUB_TOKEN}', description: 'A GitHub personal access token' }], 'https://github.com/github/github-mcp-server'),
  item('playwright', 'Playwright', 'Drive a real browser: navigate, click, fill forms, take snapshots.', 'npm · @playwright/mcp', { type: 'stdio', command: 'npx', args: ['-y', '@playwright/mcp@latest'] }, [], 'https://github.com/microsoft/playwright-mcp'),
  item('context7', 'Context7', 'Up-to-date library documentation and code examples for any package.', 'remote · mcp.context7.com', { type: 'http', url: 'https://mcp.context7.com/mcp' }, [], 'https://github.com/upstash/context7'),
  item('filesystem', 'Filesystem', 'Read, write and search files inside the folders you allow.', 'npm · @modelcontextprotocol/server-filesystem', { type: 'stdio', command: 'npx', args: ['-y', '@modelcontextprotocol/server-filesystem', '${workspaceFolder}'] }, [], 'https://github.com/modelcontextprotocol/servers'),
  item('memory', 'Memory', 'A persistent knowledge graph the model can store facts in.', 'npm · @modelcontextprotocol/server-memory', { type: 'stdio', command: 'npx', args: ['-y', '@modelcontextprotocol/server-memory'] }, [], 'https://github.com/modelcontextprotocol/servers'),
  item('sequential-thinking', 'Sequential Thinking', 'Structured step-by-step reasoning for hard problems.', 'npm · @modelcontextprotocol/server-sequential-thinking', { type: 'stdio', command: 'npx', args: ['-y', '@modelcontextprotocol/server-sequential-thinking'] }, [], 'https://github.com/modelcontextprotocol/servers'),
  item('fetch', 'Fetch', 'Fetch web pages and convert them to Markdown.', 'pypi · mcp-server-fetch', { type: 'stdio', command: 'uvx', args: ['mcp-server-fetch'] }, [], 'https://github.com/modelcontextprotocol/servers'),
  item('git', 'Git', 'Read and search a local Git repository: log, diff, blame, branches.', 'pypi · mcp-server-git', { type: 'stdio', command: 'uvx', args: ['mcp-server-git'] }, [], 'https://github.com/modelcontextprotocol/servers'),
  item('chrome-devtools', 'Chrome DevTools', 'Inspect and debug Chrome: console, network, performance traces.', 'npm · chrome-devtools-mcp', { type: 'stdio', command: 'npx', args: ['-y', 'chrome-devtools-mcp@latest'] }, [], 'https://github.com/ChromeDevTools/chrome-devtools-mcp'),
  item('notion', 'Notion', 'Search and edit Notion pages and databases (sign in on first use).', 'remote · mcp.notion.com', { type: 'http', url: 'https://mcp.notion.com/mcp' }, [], 'https://developers.notion.com/docs/mcp'),
  item('sentry', 'Sentry', 'Issues, errors and releases from Sentry (sign in on first use).', 'remote · mcp.sentry.dev', { type: 'http', url: 'https://mcp.sentry.dev/mcp' }, [], 'https://docs.sentry.io/product/sentry-mcp/'),
  item('linear', 'Linear', 'Create and update Linear issues and projects (sign in on first use).', 'remote · mcp.linear.app', { type: 'http', url: 'https://mcp.linear.app/mcp' }, [], 'https://linear.app/docs/mcp'),
]
