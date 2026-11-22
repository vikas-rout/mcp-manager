// The official MCP Registry (registry.modelcontextprotocol.io): search and
// turn an entry into a ready-to-save server config.
import type { ServerConfig } from './types'

export const REGISTRY_URL = 'https://registry.modelcontextprotocol.io/v0/servers'

export interface RegistryInput {
  name: string
  description?: string
  isRequired?: boolean
  isSecret?: boolean
  default?: string
  kind: 'env' | 'header'
}

export interface RegistryItem {
  id: string
  name: string
  title: string
  description: string
  version?: string
  repository?: string
  website?: string
  /** One per way of running it: a package (stdio) or a remote URL. */
  options: { label: string; config: ServerConfig; inputs: RegistryInput[] }[]
}

type Json = Record<string, any>

export function registrySearchUrl(query: string, cursor?: string, limit = 30): string {
  const p = [`limit=${limit}`, 'version=latest']
  if (query.trim()) p.push(`search=${encodeURIComponent(query.trim())}`)
  if (cursor) p.push(`cursor=${encodeURIComponent(cursor)}`)
  return `${REGISTRY_URL}?${p.join('&')}`
}

function packageOption(pkg: Json): RegistryItem['options'][number] | undefined {
  const type = String(pkg.registryType ?? pkg.registry_type ?? '').toLowerCase()
  const id = String(pkg.identifier ?? pkg.name ?? '')
  const version = pkg.version ? String(pkg.version) : undefined
  const transport = String(pkg.transport?.type ?? 'stdio')
  if (!id || transport !== 'stdio') return undefined
  const pkgArgs: string[] = []
  for (const a of (pkg.packageArguments ?? []) as Json[]) {
    if (a.type === 'named' && a.name) pkgArgs.push(String(a.name), ...(a.value || a.default ? [String(a.value ?? a.default)] : []))
    else if (a.value || a.default) pkgArgs.push(String(a.value ?? a.default))
  }
  let config: ServerConfig
  if (type === 'npm') config = { command: 'npx', args: ['-y', version ? `${id}@${version}` : id, ...pkgArgs] }
  else if (type === 'pypi') config = { command: 'uvx', args: [version ? `${id}==${version}` : id, ...pkgArgs] }
  else if (type === 'oci' || type === 'docker') config = { command: 'docker', args: ['run', '-i', '--rm', id, ...pkgArgs] }
  else if (type === 'nuget') config = { command: 'dnx', args: [version ? `${id}@${version}` : id, '--yes', ...pkgArgs] }
  else return undefined
  const inputs: RegistryInput[] = ((pkg.environmentVariables ?? []) as Json[]).map(v => ({
    name: String(v.name),
    description: v.description,
    isRequired: !!v.isRequired,
    isSecret: !!v.isSecret,
    default: v.default ?? v.value,
    kind: 'env' as const,
  }))
  if (inputs.length) config.env = Object.fromEntries(inputs.map(i => [i.name, i.default ?? '']))
  return { label: `${type} · ${id}`, config: { type: 'stdio', ...config }, inputs }
}

function remoteOption(remote: Json): RegistryItem['options'][number] | undefined {
  const url = String(remote.url ?? '')
  if (!url) return undefined
  const t = String(remote.type ?? remote.transport_type ?? 'streamable-http')
  const inputs: RegistryInput[] = ((remote.headers ?? []) as Json[]).map(h => ({
    name: String(h.name),
    description: h.description,
    isRequired: !!h.isRequired,
    isSecret: !!h.isSecret,
    default: h.value ?? h.default,
    kind: 'header' as const,
  }))
  const config: ServerConfig = { type: t === 'sse' ? 'sse' : 'http', url }
  if (inputs.length) config.headers = Object.fromEntries(inputs.map(i => [i.name, i.default ?? '']))
  return { label: `remote · ${url.replace(/^https?:\/\//, '')}`, config, inputs }
}

export function parseRegistry(body: Json): { items: RegistryItem[]; nextCursor?: string } {
  const items: RegistryItem[] = []
  for (const row of (body.servers ?? []) as Json[]) {
    const s: Json = row.server ?? row
    const options = [
      ...((s.remotes ?? []) as Json[]).map(remoteOption),
      ...((s.packages ?? []) as Json[]).map(packageOption),
    ].filter((o): o is RegistryItem['options'][number] => !!o)
    if (!options.length) continue
    const name = String(s.name ?? '')
    items.push({
      id: `${name}@${s.version ?? ''}`,
      name,
      title: String(s.title ?? name.split('/').pop() ?? name),
      description: String(s.description ?? ''),
      version: s.version,
      repository: s.repository?.url,
      website: s.websiteUrl,
      options,
    })
  }
  return { items, nextCursor: body.metadata?.nextCursor ?? body.metadata?.next_cursor }
}

/** A config-safe server name for a registry entry (`io.github.foo/bar-mcp` → `bar-mcp`). */
export function suggestName(item: RegistryItem): string {
  const last = item.name.split('/').pop() ?? item.name
  return last.replace(/[^A-Za-z0-9_.-]/g, '-').replace(/^-+|-+$/g, '') || 'server'
}
