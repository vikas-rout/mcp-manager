import * as vscode from 'vscode'

import { nodeEnv, nodeIO, probe } from '../../core/node/nodeHost'
import { CATALOG, CLIENT_LABELS, McpManager, parseRegistry, registrySearchUrl } from '../../core/src/index'
import type { ClientId, ProbeResult, SourceState } from '../../core/src/index'

type Msg = { type: string; [k: string]: any }

/** Holds the manager, the status of each checked server and every open view. */
class Controller {
  private views = new Set<vscode.Webview>()
  private status = new Map<string, ProbeResult | 'checking'>()
  private checkedOnce = false
  private watchers: vscode.FileSystemWatcher[] = []
  private refreshTimer: NodeJS.Timeout | undefined
  /** How many webviews have loaded their script (used by tests). */
  readyCount = 0

  constructor(private ctx: vscode.ExtensionContext) {
    ctx.subscriptions.push(vscode.workspace.onDidChangeWorkspaceFolders(() => this.rewatch()))
    this.rewatch()
  }

  private workspace(): string | undefined {
    return vscode.workspace.workspaceFolders?.[0]?.uri.fsPath
  }

  manager(): McpManager {
    return new McpManager(nodeIO, nodeEnv(this.workspace()))
  }

  private key(sourceId: string, name: string) {
    return `${sourceId}\u0000${name}`
  }

  /** Re-reads config files when any of them changes on disk. */
  private rewatch() {
    this.watchers.forEach(w => w.dispose())
    const paths = [...new Set(this.manager().sources().map(s => s.path))]
    this.watchers = paths.map(p => {
      const uri = vscode.Uri.file(p)
      const w = vscode.workspace.createFileSystemWatcher(new vscode.RelativePattern(vscode.Uri.joinPath(uri, '..'), uri.path.split('/').pop()!))
      const onChange = () => {
        clearTimeout(this.refreshTimer)
        this.refreshTimer = setTimeout(() => this.pushState(), 300)
      }
      w.onDidChange(onChange)
      w.onDidCreate(onChange)
      w.onDidDelete(onChange)
      return w
    })
    this.ctx.subscriptions.push(...this.watchers)
  }

  attach(webview: vscode.Webview): vscode.Disposable {
    this.views.add(webview)
    const sub = webview.onDidReceiveMessage((m: Msg) => this.handle(webview, m))
    return new vscode.Disposable(() => {
      sub.dispose()
      this.views.delete(webview)
    })
  }

  private post(msg: Msg, only?: vscode.Webview) {
    for (const v of only ? [only] : this.views) void v.postMessage(msg)
  }

  private async state(): Promise<SourceState[]> {
    const clients = vscode.workspace.getConfiguration('mcpManager').get<ClientId[]>('clients') ?? []
    return (await this.manager().list()).filter(s => clients.includes(s.client))
  }

  async pushState(only?: vscode.Webview) {
    try {
      const sources = await this.state()
      const status = Object.fromEntries(this.status)
      this.post({ type: 'state', sources, status, clients: CLIENT_LABELS, workspace: this.workspace() ?? null }, only)
      if (!this.checkedOnce && vscode.workspace.getConfiguration('mcpManager').get('autoCheck')) {
        this.checkedOnce = true
        void this.checkAll(sources)
      }
    } catch (err) {
      this.post({ type: 'error', message: String(err) }, only)
    }
  }

  async checkAll(sources?: SourceState[]) {
    const list = (sources ?? (await this.state())).flatMap(s => s.servers.filter(x => x.enabled))
    let i = 0
    const worker = async () => {
      while (i < list.length) {
        const s = list[i++]
        await this.check(s.sourceId, s.name)
      }
    }
    await Promise.all([worker(), worker(), worker()])
  }

  async check(sourceId: string, name: string) {
    const server = (await this.state()).find(s => s.id === sourceId)?.servers.find(x => x.name === name)
    if (!server) return
    const k = this.key(sourceId, name)
    this.status.set(k, 'checking')
    this.post({ type: 'status', key: k, status: 'checking' })
    const result = await probe(server.config, this.workspace())
    this.status.set(k, result)
    this.post({ type: 'status', key: k, status: result })
  }

  private async run(webview: vscode.Webview, id: number | undefined, fn: () => Promise<unknown>) {
    try {
      const value = await fn()
      if (id !== undefined) this.post({ type: 'reply', id, ok: true, value }, webview)
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err)
      if (id !== undefined) this.post({ type: 'reply', id, ok: false, error: message }, webview)
      else void vscode.window.showErrorMessage(`MCP Manager: ${message}`)
    }
  }

  private async handle(webview: vscode.Webview, m: Msg) {
    const mgr = this.manager()
    switch (m.type) {
      case 'ready':
        this.readyCount++
        return this.pushState(webview)
      case 'refresh':
        return this.pushState()
      case 'check':
        return this.check(m.sourceId, m.name)
      case 'checkAll':
        return this.checkAll()
      case 'save':
        return this.run(webview, m.id, async () => {
          await mgr.save(m.sourceId, m.name, m.config, m.previousName)
          if (m.previousName && m.previousName !== m.name) this.status.delete(this.key(m.sourceId, m.previousName))
          await this.pushState()
          if (m.check) void this.check(m.sourceId, m.name)
        })
      case 'import':
        return this.run(webview, m.id, async () => {
          const added = await mgr.importJson(m.sourceId, m.text)
          await this.pushState()
          added.forEach(n => void this.check(m.sourceId, n))
          return added
        })
      case 'toggle':
        return this.run(webview, undefined, async () => {
          await mgr.setEnabled(m.sourceId, m.name, m.enabled)
          await this.pushState()
          if (m.enabled) void this.check(m.sourceId, m.name)
          else {
            this.status.delete(this.key(m.sourceId, m.name))
            this.post({ type: 'status', key: this.key(m.sourceId, m.name), status: null })
          }
        })
      case 'toggleTool':
        return this.run(webview, undefined, async () => {
          await mgr.setToolEnabled(m.sourceId, m.name, m.tool, m.enabled)
          await this.pushState()
        })
      case 'remove': {
        const pick = await vscode.window.showWarningMessage(`Remove MCP server "${m.name}"?`, { modal: true, detail: `It is deleted from ${m.path}.` }, 'Remove')
        if (pick !== 'Remove') return
        return this.run(webview, undefined, async () => {
          await mgr.remove(m.sourceId, m.name)
          this.status.delete(this.key(m.sourceId, m.name))
          await this.pushState()
        })
      }
      case 'copy':
        return this.run(webview, m.id, async () => {
          await mgr.copy(m.sourceId, m.name, m.targetId, m.newName)
          await this.pushState()
        })
      case 'openFile': {
        const uri = vscode.Uri.file(m.path)
        try {
          await vscode.workspace.fs.stat(uri)
        } catch {
          await nodeIO.write(m.path, '{}\n')
        }
        const doc = await vscode.workspace.openTextDocument(uri)
        const editor = await vscode.window.showTextDocument(doc)
        if (m.name) {
          const at = doc.getText().indexOf(JSON.stringify(m.name) + ':')
          if (at >= 0) {
            const pos = doc.positionAt(at)
            editor.selection = new vscode.Selection(pos, pos)
            editor.revealRange(new vscode.Range(pos, pos), vscode.TextEditorRevealType.InCenter)
          }
        }
        return
      }
      case 'openExternal':
        if (/^https?:\/\//.test(m.url)) void vscode.env.openExternal(vscode.Uri.parse(m.url))
        return
      case 'copyText':
        await vscode.env.clipboard.writeText(m.text)
        void vscode.window.setStatusBarMessage('Copied to clipboard', 2000)
        return
      case 'registry':
        return this.run(webview, m.id, async () => {
          if (!m.query && !m.cursor) return { items: CATALOG, catalog: true }
          const res = await fetch(registrySearchUrl(m.query ?? '', m.cursor))
          if (!res.ok) throw new Error(`Registry answered HTTP ${res.status}`)
          return parseRegistry((await res.json()) as any)
        })
    }
  }
}

function html(webview: vscode.Webview, ctx: vscode.ExtensionContext, mode: 'sidebar' | 'panel'): string {
  const media = (f: string) => webview.asWebviewUri(vscode.Uri.joinPath(ctx.extensionUri, 'media', f))
  const nonce = Array.from({ length: 24 }, () => Math.floor(Math.random() * 36).toString(36)).join('')
  return `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="UTF-8">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src ${webview.cspSource}; font-src ${webview.cspSource}; script-src 'nonce-${nonce}';">
<meta name="viewport" content="width=device-width, initial-scale=1.0">
<link href="${media('main.css')}" rel="stylesheet">
<title>MCP Manager</title>
</head>
<body class="mode-${mode}">
<div id="app"></div>
<script nonce="${nonce}" src="${media('main.js')}"></script>
</body>
</html>`
}

export function activate(ctx: vscode.ExtensionContext) {
  const controller = new Controller(ctx)
  let panel: vscode.WebviewPanel | undefined
  let sidebar: vscode.WebviewView | undefined

  const openPanel = () => {
    if (panel) {
      panel.reveal()
      return panel
    }
    panel = vscode.window.createWebviewPanel('mcpManager.panel', 'MCP Manager', vscode.ViewColumn.Active, {
      enableScripts: true,
      retainContextWhenHidden: true,
      localResourceRoots: [vscode.Uri.joinPath(ctx.extensionUri, 'media')],
    })
    panel.iconPath = vscode.Uri.joinPath(ctx.extensionUri, 'media', 'icon.png')
    panel.webview.html = html(panel.webview, ctx, 'panel')
    const sub = controller.attach(panel.webview)
    panel.onDidDispose(() => {
      sub.dispose()
      panel = undefined
    })
    return panel
  }

  ctx.subscriptions.push(
    vscode.window.registerWebviewViewProvider(
      'mcpManager.sidebar',
      {
        resolveWebviewView(view) {
          sidebar = view
          view.webview.options = { enableScripts: true, localResourceRoots: [vscode.Uri.joinPath(ctx.extensionUri, 'media')] }
          view.webview.html = html(view.webview, ctx, 'sidebar')
          const sub = controller.attach(view.webview)
          view.onDidDispose(() => {
            sub.dispose()
            sidebar = undefined
          })
        },
      },
      { webviewOptions: { retainContextWhenHidden: true } },
    ),
    vscode.commands.registerCommand('mcpManager.open', () => openPanel()),
    vscode.commands.registerCommand('mcpManager.refresh', () => controller.pushState()),
    vscode.commands.registerCommand('mcpManager.checkAll', () => controller.checkAll()),
    vscode.commands.registerCommand('mcpManager.add', () => {
      const target = sidebar?.visible ? sidebar.webview : openPanel().webview
      setTimeout(() => void target.postMessage({ type: 'showAdd' }), panel && target === panel.webview ? 300 : 0)
    }),
    vscode.workspace.onDidChangeConfiguration(e => {
      if (e.affectsConfiguration('mcpManager')) void controller.pushState()
    }),
  )

  // Exposed for integration tests.
  return { controller }
}

export function deactivate() {}
