// Copies the shared core into the Claude Code mod (a mod may only import its
// own files). `--to <dir>` also mirrors the whole mod folder there, e.g. into
// a Claude Code dev-mods folder for hot reloading.
import { cpSync, mkdirSync, readdirSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'

const root = fileURLToPath(new URL('..', import.meta.url))
const coreSrc = join(root, 'core', 'src')
const modDir = join(root, 'claude-code')
const dest = join(modDir, 'hooks', 'core')

rmSync(dest, { recursive: true, force: true })
mkdirSync(dest, { recursive: true })
for (const f of readdirSync(coreSrc)) if (f.endsWith('.ts')) cpSync(join(coreSrc, f), join(dest, f))
console.log(`core -> ${dest}`)

const i = process.argv.indexOf('--to')
if (i > 0) {
  const to = process.argv[i + 1]
  rmSync(join(to, 'hooks'), { recursive: true, force: true })
  cpSync(modDir, to, { recursive: true, filter: src => !src.includes(`${join('.claude-plugin', 'types')}`) })
  console.log(`mod -> ${to}`)
}
