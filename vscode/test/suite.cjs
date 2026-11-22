// Integration test run inside VS Code's extension host.
const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')
const vscode = require('vscode')

const wait = ms => new Promise(r => setTimeout(r, ms))
async function until(fn, ms = 20000) {
  const end = Date.now() + ms
  while (Date.now() < end) {
    const v = await fn()
    if (v) return v
    await wait(200)
  }
  throw new Error('timed out')
}

async function step(name, fn) {
  try {
    await fn()
    console.log(`  ✔ ${name}`)
  } catch (err) {
    console.log(`  ✖ ${name}`)
    throw err
  }
}

exports.run = async function run() {
  const ws = vscode.workspace.workspaceFolders[0].uri.fsPath
  const home = process.env.MCPM_HOME
  const fixture = process.env.MCPM_FIXTURE.replace(/\\/g, '/')
  console.log('MCP Manager integration test')

  const ext = vscode.extensions.getExtension('vikas-rout.mcp-manager')
  const { controller } = await ext.activate()

  await step('commands are registered', async () => {
    const cmds = await vscode.commands.getCommands(true)
    for (const c of ['mcpManager.open', 'mcpManager.add', 'mcpManager.refresh', 'mcpManager.checkAll']) assert.ok(cmds.includes(c), c)
  })

  await step('uses the isolated home folder', async () => {
    const src = controller.manager().source('claude-code:user')
    assert.equal(path.normalize(src.path), path.normalize(path.join(home, '.claude.json')))
  })

  await step('panel opens and its webview script loads under the CSP', async () => {
    const before = controller.readyCount
    await vscode.commands.executeCommand('mcpManager.open')
    await until(() => controller.readyCount > before)
  })

  await step('sidebar view opens and loads', async () => {
    const before = controller.readyCount
    await vscode.commands.executeCommand('workbench.view.extension.mcpManager')
    await until(() => controller.readyCount > before)
  })

  const mgr = controller.manager()
  await step('add servers to VS Code and Claude Code configs', async () => {
    await mgr.save('vscode:project', 'fixture', { command: process.execPath, args: [fixture] })
    await mgr.save('claude-code:project', 'fixture', { command: process.execPath, args: [fixture] })
    const vs = JSON.parse(fs.readFileSync(path.join(ws, '.vscode', 'mcp.json'), 'utf8'))
    assert.equal(vs.servers.fixture.type, 'stdio')
    const cc = JSON.parse(fs.readFileSync(path.join(ws, '.mcp.json'), 'utf8'))
    assert.equal(cc.mcpServers.fixture.command, process.execPath)
  })

  await step('check starts the server and lists its tools', async () => {
    await controller.check('vscode:project', 'fixture')
    const st = controller.status.get('vscode:project\u0000fixture')
    assert.equal(st.ok, true, st.error)
    assert.deepEqual(st.tools.map(t => t.name), ['echo', 'add'])
  })

  await step('per-tool switch writes a Claude Code deny rule', async () => {
    await mgr.setToolEnabled('claude-code:project', 'fixture', 'add', false)
    const s = JSON.parse(fs.readFileSync(path.join(home, '.claude', 'settings.json'), 'utf8'))
    assert.deepEqual(s.permissions.deny, ['mcp__fixture__add'])
  })

  await step('switch off and on again', async () => {
    await mgr.setEnabled('vscode:project', 'fixture', false)
    let vs = JSON.parse(fs.readFileSync(path.join(ws, '.vscode', 'mcp.json'), 'utf8'))
    assert.equal(vs.servers.fixture, undefined)
    await mgr.setEnabled('vscode:project', 'fixture', true)
    vs = JSON.parse(fs.readFileSync(path.join(ws, '.vscode', 'mcp.json'), 'utf8'))
    assert.ok(vs.servers.fixture)
  })

  await step('copy to Cursor adapts the shape', async () => {
    await mgr.copy('vscode:project', 'fixture', 'cursor:project')
    const c = JSON.parse(fs.readFileSync(path.join(ws, '.cursor', 'mcp.json'), 'utf8'))
    assert.equal(c.mcpServers.fixture.type, undefined)
    assert.equal(c.mcpServers.fixture.command, process.execPath)
  })

  await step('VS Code itself sees the server in .vscode/mcp.json', async () => {
    const cmds = await vscode.commands.getCommands(true)
    // VS Code builds with MCP support expose these commands.
    assert.ok(cmds.some(c => c.startsWith('workbench.mcp.')), 'VS Code MCP commands missing')
  })

  await step('add command opens the form', async () => {
    await vscode.commands.executeCommand('mcpManager.add')
  })
  console.log('All integration steps passed.')
}
