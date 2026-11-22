# MCP Manager

Manage your MCP (Model Context Protocol) servers in one place, Cursor-style: for **VS Code** and **Claude Code** (Desktop app, the Claude panel in VS Code, and the terminal).

It reads and writes the real config files of every client on your machine, so a server you add or switch off here is the same server those apps see.

| Client | Files |
| --- | --- |
| Claude Code | `~/.claude.json` (user and per-project "local" scope), `<project>/.mcp.json` |
| VS Code | `<user>/Code/User/mcp.json`, `<workspace>/.vscode/mcp.json` |
| Cursor | `~/.cursor/mcp.json`, `<project>/.cursor/mcp.json` |
| Claude Desktop | `claude_desktop_config.json` |
| Windsurf | `~/.codeium/windsurf/mcp_config.json` |

## Features

- **All servers, grouped by client and scope**, with a filter and a search box.
- **Switch servers on/off** without losing them. A switched-off server's definition is kept in `~/.mcp-manager/disabled.json` and put back unchanged when you switch it on.
- **Status and tools**: "Check" starts the server (stdio) or calls it (Streamable HTTP / SSE), runs the MCP handshake and lists its **tools, resources and prompts**, with the server's output log when something fails. VS Code checks every switched-on server when it opens (can be turned off).
- **Per-tool switches** for Claude Code servers, saved as `permissions.deny` rules (`mcp__server__tool`) in `~/.claude/settings.json`.
- **Add / edit** with a form (stdio command, arguments, environment, working directory; or URL and headers) or **paste JSON** straight from a README (`{"mcpServers": {...}}`, `{"servers": {...}}` or `{"name": {...}}`).
- **Copy a server to another client**: shapes are adapted (VS Code `servers` + `type`, Windsurf `serverUrl`, Cursor without `type`, ...).
- **Browse**: popular servers plus search across the official [MCP Registry](https://registry.modelcontextprotocol.io), one click to install (you fill in any keys it needs first).
- `${env:NAME}` / `${NAME}` in configs are resolved from your environment when checking, so secrets can stay out of the files.

## VS Code extension

Install the `.vsix` from [Releases](https://github.com/vikas-rout/mcp-manager/releases) (or build it, below):

```powershell
code --install-extension mcp-manager-0.1.0.vsix
```

Open it from the **MCP Manager** icon in the activity bar, or `MCP Manager: Open MCP Manager` in the command palette for a full editor tab.

Settings: `mcpManager.autoCheck` (check servers when opened), `mcpManager.clients` (which clients to show).

## Claude Code plugin (Desktop, VS Code panel, terminal)

Install from this repository's marketplace inside Claude Code:

```
/plugin marketplace add vikas-rout/mcp-manager
/plugin install mcp-manager@mcp-manager
```

Then run `/mcp-manager` to open the pane. Claude Code loads MCP config changes in a new session (or reconnect from `/mcp`); the pane tells you when that applies.

## Develop

```powershell
npm install
npm test                 # core unit tests (config edits, probes against real stdio + HTTP servers, registry)
npm run test:vscode      # integration test inside a real VS Code (set VSCODE_PATH to use an installed one)
npm run sync:claude      # copy the shared core into the Claude Code plugin
claude plugin test claude-code   # Claude Code plugin tests on every surface
npm run package:vscode   # build dist/mcp-manager-<version>.vsix
```

Layout:

- `core/` – shared TypeScript with no host dependencies: config sources, the manager, the MCP probe, the registry client. `core/node/` adds Node file access and process spawning.
- `vscode/` – the extension (webview UI in `vscode/media/`, a browser preview with a fake host in `vscode/dev/`).
- `claude-code/` – the Claude Code plugin: a pane drawn with Claude Code's UI elements; `hooks/core` is a copy of `core/src` made by `npm run sync:claude`.

## License

MIT
