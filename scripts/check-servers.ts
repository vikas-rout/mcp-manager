// Lists every MCP server configured on this machine and checks each one.
// Usage: npx tsx scripts/check-servers.ts [workspace-folder]
import { nodeEnv, nodeIO, probe } from '../core/node/nodeHost'
import { McpManager } from '../core/src/index'

async function main() {
  const mgr = new McpManager(nodeIO, nodeEnv(process.argv[2] ?? process.cwd()))
  for (const src of await mgr.list()) {
    for (const s of src.servers) {
      if (!s.enabled) {
        console.log(`${src.id}  ${s.name}  (off)`)
        continue
      }
      const r = await probe(s.config)
      console.log(`${src.id}  ${s.name}  ${r.ok ? `ok: ${r.serverName ?? '?'}, ${r.tools.length} tools, ${r.durationMs} ms` : `FAILED: ${r.error}`}`)
    }
  }
}

void main()
