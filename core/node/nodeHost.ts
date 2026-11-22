// Node implementations of the host pieces the core needs: file access,
// a stdio probe over child_process, and fetch for HTTP servers.
import { spawn } from 'node:child_process'
import { promises as fs } from 'node:fs'
import * as os from 'node:os'
import * as path from 'node:path'

import { LineReader, ProbeSession, probeHttp, resolveStdio } from '../src/probe'
import { transportOf } from '../src/sources'
import type { HostEnv, HostIO, ProbeResult, ServerConfig } from '../src/types'

export const nodeIO: HostIO = {
  async read(p) {
    try {
      return await fs.readFile(p, 'utf8')
    } catch (err: any) {
      if (err?.code === 'ENOENT') return undefined
      throw err
    }
  },
  async write(p, text) {
    await fs.mkdir(path.dirname(p), { recursive: true })
    // Write then rename so a crash never leaves a half-written config.
    const tmp = `${p}.mcpm-${process.pid}.tmp`
    await fs.writeFile(tmp, text, 'utf8')
    await fs.rename(tmp, p)
  },
}

export function nodeEnv(workspace?: string): HostEnv {
  const platform = process.platform === 'win32' || process.platform === 'darwin' ? process.platform : 'linux'
  return { home: os.homedir(), appData: process.env.APPDATA, platform, workspace }
}

function quoteWin(a: string): string {
  return /[\s"&|<>^()]/.test(a) ? `"${a.replace(/"/g, '""')}"` : a
}

export function probeVars(workspace?: string): Record<string, string | undefined> {
  return { ...process.env, HOME: process.env.HOME ?? os.homedir(), __WORKSPACE__: workspace }
}

export async function probeStdio(c: ServerConfig, workspace?: string, timeoutMs = 30000): Promise<ProbeResult> {
  const started = Date.now()
  const session = new ProbeSession(false)
  const r = session.result
  const launch = resolveStdio(c, probeVars(workspace))
  if (launch.missing.length) r.log.push(`Unresolved variables: ${launch.missing.join(', ')}`)
  r.log.push(`$ ${[launch.command, ...launch.args].join(' ')}`)
  return new Promise<ProbeResult>(resolve => {
    const isWin = process.platform === 'win32'
    // On Windows, npx/uvx are .cmd shims that only start through the shell.
    const child = isWin
      ? spawn([launch.command, ...launch.args].map(quoteWin).join(' '), { shell: true, cwd: launch.cwd ?? workspace, env: { ...process.env, ...launch.env }, windowsHide: true })
      : spawn(launch.command, launch.args, { cwd: launch.cwd ?? workspace, env: { ...process.env, ...launch.env } })
    let finished = false
    const finish = () => {
      if (finished) return
      finished = true
      clearTimeout(timer)
      r.durationMs = Date.now() - started
      try {
        if (isWin && child.pid) spawn('taskkill', ['/pid', String(child.pid), '/t', '/f'], { windowsHide: true })
        else child.kill()
      } catch {
        /* already gone */
      }
      resolve(r)
    }
    const send = (msgs: object[]) => {
      for (const m of msgs) child.stdin?.write(JSON.stringify(m) + '\n')
    }
    const reader = new LineReader(
      m => {
        send(session.receive(m))
        if (session.done) finish()
      },
      line => r.log.push(line),
    )
    const timer = setTimeout(() => {
      session.fail(r.ok ? 'Timed out listing tools.' : `No answer within ${timeoutMs / 1000}s.`)
      finish()
    }, timeoutMs)
    child.stdout?.setEncoding('utf8').on('data', (d: string) => reader.push(d))
    child.stderr?.setEncoding('utf8').on('data', (d: string) => {
      for (const l of d.split(/\r?\n/)) if (l.trim()) r.log.push(l.trimEnd())
      if (r.log.length > 300) r.log.splice(0, r.log.length - 300)
    })
    child.on('error', err => {
      session.fail(`Could not start "${launch.command}": ${err.message}`)
      finish()
    })
    child.on('exit', code => {
      if (!session.done) {
        session.fail(`Server exited (code ${code}) before answering.${r.log.length ? ' See the log.' : ''}`)
        finish()
      }
    })
    child.stdin?.on('error', () => {})
    send(session.start())
  })
}

export async function probe(c: ServerConfig, workspace?: string): Promise<ProbeResult> {
  if (transportOf(c) === 'stdio') return probeStdio(c, workspace)
  return probeHttp(
    c,
    async (url, init) => {
      const ctl = new AbortController()
      const t = setTimeout(() => ctl.abort(), 20000)
      try {
        const res = await fetch(url, { ...init, signal: ctl.signal })
        const headers: Record<string, string> = {}
        res.headers.forEach((v, k) => (headers[k] = v))
        // An SSE GET stays open: read only the start of it.
        const text = init.method === 'GET' ? '' : await res.text()
        if (init.method === 'GET') ctl.abort()
        return { status: res.status, headers, text }
      } finally {
        clearTimeout(t)
      }
    },
    probeVars(workspace),
    Date.now,
  )
}
