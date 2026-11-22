// A dependency-free stdio MCP server used by the tests.
import { createInterface } from 'node:readline'

const send = m => process.stdout.write(JSON.stringify(m) + '\n')
process.stderr.write('fixture server starting\n')
createInterface({ input: process.stdin }).on('line', line => {
  const m = JSON.parse(line)
  if (m.id === undefined) return
  const reply = result => send({ jsonrpc: '2.0', id: m.id, result })
  switch (m.method) {
    case 'initialize':
      return reply({ protocolVersion: m.params.protocolVersion, capabilities: { tools: {}, resources: {}, prompts: {} }, serverInfo: { name: 'fixture', version: '1.2.3' } })
    case 'tools/list':
      return reply({ tools: [{ name: 'echo', description: 'Echo text back', inputSchema: { type: 'object' } }, { name: 'add', description: 'Add numbers', inputSchema: { type: 'object' } }] })
    case 'resources/list':
      return reply({ resources: [{ uri: 'mem://hello', name: 'hello' }] })
    case 'prompts/list':
      return send({ jsonrpc: '2.0', id: m.id, error: { code: -32601, message: 'Method not found' } })
    default:
      return send({ jsonrpc: '2.0', id: m.id, error: { code: -32601, message: 'Method not found' } })
  }
})
