// Bundles the VS Code extension (and the shared core it imports) into one file.
import { build } from 'esbuild'
import { fileURLToPath } from 'node:url'

const p = rel => fileURLToPath(new URL(rel, import.meta.url))
const production = process.argv.includes('--production')
await build({
  entryPoints: [p('../vscode/src/extension.ts')],
  outfile: p('../vscode/out/extension.js'),
  bundle: true,
  platform: 'node',
  format: 'cjs',
  target: 'node20',
  external: ['vscode'],
  sourcemap: !production,
  minify: production,
  logLevel: 'info',
})
