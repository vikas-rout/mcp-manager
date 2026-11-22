// Runs the extension's integration test inside a real VS Code, with a
// throwaway home folder so no real MCP config is touched.
// VSCODE_PATH=path/to/Code.exe uses an installed VS Code; otherwise one is downloaded.
import { runTests } from '@vscode/test-electron'
import { mkdtempSync, mkdirSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'

const root = mkdtempSync(join(tmpdir(), 'mcpm-vscode-'))
const home = join(root, 'home')
const ws = join(root, 'workspace')
mkdirSync(home, { recursive: true })
mkdirSync(ws, { recursive: true })

await runTests({
  vscodeExecutablePath: process.env.VSCODE_PATH || undefined,
  extensionDevelopmentPath: fileURLToPath(new URL('..', import.meta.url)),
  extensionTestsPath: fileURLToPath(new URL('./suite.cjs', import.meta.url)),
  launchArgs: [ws, '--disable-extensions', '--user-data-dir', join(root, 'user-data'), '--skip-welcome', '--skip-release-notes', '--disable-workspace-trust'],
  extensionTestsEnv: {
    USERPROFILE: home,
    HOME: home,
    APPDATA: join(home, 'AppData', 'Roaming'),
    MCPM_FIXTURE: fileURLToPath(new URL('../../core/test/fixture-server.mjs', import.meta.url)),
    MCPM_HOME: home,
  },
})
