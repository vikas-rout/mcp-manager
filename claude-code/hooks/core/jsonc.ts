// Minimal JSONC reader: strips // and /* */ comments and trailing commas
// (VS Code's mcp.json allows both), then JSON.parse.

export function parseJsonc(text: string): unknown {
  let out = ''
  let i = 0
  const n = text.length
  while (i < n) {
    const c = text[i]
    if (c === '"') {
      let j = i + 1
      while (j < n && text[j] !== '"') j += text[j] === '\\' ? 2 : 1
      out += text.slice(i, j + 1)
      i = j + 1
    } else if (c === '/' && text[i + 1] === '/') {
      while (i < n && text[i] !== '\n') i++
    } else if (c === '/' && text[i + 1] === '*') {
      i += 2
      while (i < n && !(text[i] === '*' && text[i + 1] === '/')) i++
      i += 2
    } else {
      out += c
      i++
    }
  }
  out = out.replace(/,(\s*[}\]])/g, '$1')
  if (out.trim() === '') return {}
  return JSON.parse(out)
}

export function getAt(root: unknown, keyPath: string[]): unknown {
  let cur: unknown = root
  for (const k of keyPath) {
    if (cur === null || typeof cur !== 'object') return undefined
    cur = (cur as Record<string, unknown>)[k]
  }
  return cur
}

/** Returns the object at keyPath, creating empty objects along the way. */
export function ensureAt(root: Record<string, unknown>, keyPath: string[]): Record<string, unknown> {
  let cur = root
  for (const k of keyPath) {
    const next = cur[k]
    if (next === null || typeof next !== 'object' || Array.isArray(next)) cur[k] = {}
    cur = cur[k] as Record<string, unknown>
  }
  return cur
}
