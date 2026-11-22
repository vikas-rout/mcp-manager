// MCP Manager webview. Plain JS, no build step. Talks to the extension with postMessage.
;(function () {
  const vscode = typeof acquireVsCodeApi === 'function' ? acquireVsCodeApi() : window.__mockVsCode
  const saved = vscode.getState() || {}
  const S = {
    sources: [],
    status: {},
    clients: {},
    workspace: null,
    loaded: false,
    tab: 'installed',
    filter: saved.filter || 'all',
    search: '',
    expanded: new Set(saved.expanded || []),
    open: {}, // per-server open sub-sections: key -> Set
    menu: null, // key of the server whose menu is open
    form: null,
    dialog: null,
    lastTarget: saved.lastTarget || null,
    reg: { query: '', items: null, catalog: true, loading: false, cursor: null, error: null },
    error: null,
  }
  const app = document.getElementById('app')
  let nextId = 1
  const waiting = new Map()

  const persist = () => vscode.setState({ filter: S.filter, expanded: [...S.expanded], lastTarget: S.lastTarget })
  const call = (type, payload) =>
    new Promise((resolve, reject) => {
      const id = nextId++
      waiting.set(id, { resolve, reject })
      vscode.postMessage({ type, id, ...payload })
    })
  const send = (type, payload) => vscode.postMessage({ type, ...payload })

  const esc = s =>
    String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c])
  const keyOf = (sourceId, name) => `${sourceId}\u0000${name}`
  const enc = s => encodeURIComponent(s)
  const dec = s => decodeURIComponent(s)

  // ---------- icons (inline SVG, currentColor) ----------
  const icon = (name, size = 16) => {
    const p = {
      add: 'M8 3v10M3 8h10',
      refresh: 'M13 8a5 5 0 1 1-1.5-3.6M13 3v3h-3',
      pulse: 'M1.5 8h3l2-5 3 10 2-5h3',
      chevron: 'M6 4l4 4-4 4',
      more: '',
      back: 'M10 3L5 8l5 5',
      file: 'M4 1.5h5l3 3v10H4zM9 1.5v3h3',
      search: 'M7 12A5 5 0 1 0 7 2a5 5 0 0 0 0 10zM14.5 14.5L10.6 10.6',
      external: 'M9 2.5h4.5V7M13.5 2.5L7.5 8.5M12 9.5v4H2.5V4h4',
      close: 'M4 4l8 8M12 4l-8 8',
    }[name]
    if (name === 'more')
      return `<svg width="${size}" height="${size}" viewBox="0 0 16 16" aria-hidden="true"><circle cx="3.5" cy="8" r="1.3" fill="currentColor"/><circle cx="8" cy="8" r="1.3" fill="currentColor"/><circle cx="12.5" cy="8" r="1.3" fill="currentColor"/></svg>`
    return `<svg width="${size}" height="${size}" viewBox="0 0 16 16" aria-hidden="true"><path d="${p}" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"/></svg>`
  }

  // ---------- helpers ----------
  function allServers() {
    return S.sources.flatMap(src => src.servers.map(s => ({ ...s, src })))
  }
  function statusOf(s) {
    if (!s.enabled) return { cls: 'off', label: 'Off' }
    const st = S.status[keyOf(s.sourceId, s.name)]
    if (!st) return { cls: 'idle', label: 'Not checked' }
    if (st === 'checking') return { cls: 'busy', label: 'Checking…' }
    if (st.ok) return { cls: 'ok', label: 'Connected' }
    return { cls: 'err', label: 'Error' }
  }
  function summary(c) {
    if (c.command) return [c.command, ...(c.args || [])].join(' ')
    return c.url || c.serverUrl || ''
  }
  function plural(n, one, many) {
    return `${n} ${n === 1 ? one : many || one + 's'}`
  }
  function defaultTarget() {
    const ids = S.sources.map(s => s.id)
    if (S.lastTarget && ids.includes(S.lastTarget)) return S.lastTarget
    for (const id of ['vscode:project', 'claude-code:project', 'vscode:user', 'claude-code:user']) if (ids.includes(id)) return id
    return ids[0]
  }
  function sourceOptions(selected, exclude) {
    const groups = {}
    for (const s of S.sources) {
      if (s.id === exclude) continue
      ;(groups[s.client] = groups[s.client] || []).push(s)
    }
    return Object.entries(groups)
      .map(
        ([client, list]) =>
          `<optgroup label="${esc(S.clients[client] || client)}">${list
            .map(s => `<option value="${esc(s.id)}" ${s.id === selected ? 'selected' : ''}>${esc(S.clients[client])} · ${esc(s.label)}</option>`)
            .join('')}</optgroup>`,
      )
      .join('')
  }

  // ---------- render ----------
  function render() {
    const focus = document.activeElement && document.activeElement.id
    const sel = focus && document.activeElement.selectionStart
    let body
    if (S.form) body = renderForm()
    else body = `${renderTop()}${S.tab === 'installed' ? renderInstalled() : renderBrowse()}`
    app.innerHTML = body + (S.dialog ? renderDialog() : '')
    if (focus) {
      const el = document.getElementById(focus)
      if (el) {
        el.focus()
        if (sel != null && el.setSelectionRange) el.setSelectionRange(sel, sel)
      }
    }
  }

  function renderTop() {
    const count = allServers().length
    return `
    <header class="top">
      <div class="tabs" role="tablist">
        <button role="tab" class="tab ${S.tab === 'installed' ? 'active' : ''}" data-action="tab" data-tab="installed" aria-selected="${S.tab === 'installed'}">Installed <span class="count">${count}</span></button>
        <button role="tab" class="tab ${S.tab === 'browse' ? 'active' : ''}" data-action="tab" data-tab="browse" aria-selected="${S.tab === 'browse'}">Browse</button>
      </div>
      <div class="top-actions">
        <button class="icon-btn" data-action="checkAll" title="Check all servers" aria-label="Check all servers">${icon('pulse')}</button>
        <button class="icon-btn" data-action="refresh" title="Reload config files" aria-label="Reload config files">${icon('refresh')}</button>
        <button class="btn primary small" data-action="add" title="Add a server">${icon('add', 14)}<span>Add</span></button>
      </div>
    </header>`
  }

  function renderInstalled() {
    if (!S.loaded) return `<div class="empty">Loading…</div>`
    const q = S.search.toLowerCase()
    const servers = allServers()
    const counts = {}
    for (const s of servers) counts[s.src.client] = (counts[s.src.client] || 0) + 1
    const clientIds = Object.keys(S.clients).filter(c => S.sources.some(s => s.client === c))
    const chips = [['all', 'All', servers.length], ...clientIds.map(c => [c, S.clients[c], counts[c] || 0])]
      .map(
        ([id, label, n]) =>
          `<button class="chip ${S.filter === id ? 'active' : ''}" data-action="filter" data-filter="${id}" aria-pressed="${S.filter === id}">${esc(label)}<span class="chip-n">${n}</span></button>`,
      )
      .join('')

    const cards = clientIds
      .filter(c => S.filter === 'all' || S.filter === c)
      .map(client => {
        const sources = S.sources.filter(s => s.client === client)
        const groups = sources
          .map(src => {
            const list = src.servers.filter(s => !q || s.name.toLowerCase().includes(q) || summary(s.config).toLowerCase().includes(q))
            if (!list.length && (q || !src.error)) return ''
            return `
            <div class="scope">
              <div class="scope-head">
                <span class="scope-label" title="${esc(src.path)}">${esc(src.label)}</span>
                <button class="link-btn" data-action="openFile" data-path="${enc(src.path)}" title="${esc(src.path)}">${icon('file', 13)}<span>Open file</span></button>
              </div>
              ${src.error ? `<div class="notice err">Could not read ${esc(src.path)}: ${esc(src.error)}</div>` : ''}
              ${list.map(s => renderRow({ ...s, src })).join('')}
            </div>`
          })
          .join('')
        const n = counts[client] || 0
        if (!groups.trim() && S.filter === 'all') return ''
        return `
        <section class="card">
          <div class="card-head"><h2>${esc(S.clients[client])}</h2><span class="muted">${plural(n, 'server')}</span></div>
          ${groups.trim() ? groups : `<div class="empty small">No servers yet. <button class="link-btn inline" data-action="add" data-target-client="${client}">Add one</button></div>`}
        </section>`
      })
      .join('')

    return `
      <div class="toolbar">
        <label class="search">${icon('search', 14)}<input id="search" type="search" placeholder="Filter servers" value="${esc(S.search)}" aria-label="Filter servers"></label>
      </div>
      <div class="chips" role="toolbar" aria-label="Filter by client">${chips}</div>
      ${S.error ? `<div class="notice err">${esc(S.error)}</div>` : ''}
      <main class="list">
        ${cards.trim() || `<div class="empty">${q ? 'No servers match your filter.' : `No MCP servers found.<br><button class="btn primary" data-action="add">${icon('add', 14)}<span>Add a server</span></button> <button class="btn" data-action="tab" data-tab="browse">Browse popular servers</button>`}</div>`}
      </main>`
  }

  function renderRow(s) {
    const k = keyOf(s.sourceId, s.name)
    const st = statusOf(s)
    const res = S.status[k]
    const expanded = S.expanded.has(k)
    const tools = res && res !== 'checking' && res.ok ? res.tools.length : null
    const off = s.disabledTools.length
    const badge = tools != null ? `<span class="badge">${plural(tools - Math.min(off, tools), 'tool')}${off ? ` <span class="muted">· ${off} off</span>` : ''}</span>` : ''
    return `
    <div class="row ${s.enabled ? '' : 'disabled'} ${expanded ? 'expanded' : ''}">
      <button class="row-main" data-action="expand" data-key="${enc(k)}" aria-expanded="${expanded}">
        <span class="chev">${icon('chevron', 12)}</span>
        <span class="dot ${st.cls}" title="${st.label}" aria-label="${st.label}"></span>
        <span class="row-text">
          <span class="row-title"><span class="name">${esc(s.name)}</span><span class="tag">${s.transport}</span>${badge}</span>
          <span class="row-sub" title="${esc(summary(s.config))}">${st.cls === 'err' ? `<span class="err-text">${esc(res.error || 'Failed')}</span>` : esc(summary(s.config))}</span>
        </span>
      </button>
      <button class="switch" role="switch" aria-checked="${s.enabled}" data-action="toggle" data-key="${enc(k)}" title="${s.enabled ? 'Switch off' : 'Switch on'}" aria-label="${esc(s.name)} ${s.enabled ? 'on' : 'off'}"><span></span></button>
      <div class="menu-wrap">
        <button class="icon-btn" data-action="menu" data-key="${enc(k)}" aria-label="More actions for ${esc(s.name)}" aria-haspopup="menu" aria-expanded="${S.menu === k}">${icon('more')}</button>
        ${S.menu === k ? renderMenu(s, k) : ''}
      </div>
    </div>
    ${expanded ? renderDetails(s, k) : ''}`
  }

  function renderMenu(s, k) {
    const ek = enc(k)
    return `<div class="menu" role="menu">
      ${s.enabled ? `<button role="menuitem" data-action="check" data-key="${ek}">Check now</button>` : ''}
      <button role="menuitem" data-action="edit" data-key="${ek}">Edit</button>
      <button role="menuitem" data-action="copyTo" data-key="${ek}">Copy to another client…</button>
      <button role="menuitem" data-action="copyJson" data-key="${ek}">Copy JSON</button>
      <button role="menuitem" data-action="openFile" data-path="${enc(s.src.path)}" data-name="${enc(s.name)}">Open in config file</button>
      <div class="sep"></div>
      <button role="menuitem" class="danger" data-action="remove" data-key="${ek}">Remove</button>
    </div>`
  }

  function section(k, id, title, count, inner, startOpen) {
    const set = S.open[k] || new Set(startOpen ? [id] : [])
    S.open[k] = set
    const open = set.has(id)
    return `<div class="sub">
      <button class="sub-head" data-action="sub" data-key="${enc(k)}" data-sub="${id}" aria-expanded="${open}">
        <span class="chev ${open ? 'open' : ''}">${icon('chevron', 12)}</span><span>${title}</span><span class="muted">${count}</span>
        <span class="sub-hint">${open ? 'Hide' : 'Show'}</span>
      </button>
      ${open ? `<div class="sub-body">${inner}</div>` : ''}
    </div>`
  }

  function renderDetails(s, k) {
    const res = S.status[k]
    const c = s.config
    const lines = []
    if (c.command) {
      lines.push(['Command', `<code>${esc(c.command)}</code>`])
      if (c.args && c.args.length) lines.push(['Arguments', c.args.map(a => `<code>${esc(a)}</code>`).join(' ')])
      if (c.cwd) lines.push(['Directory', `<code>${esc(c.cwd)}</code>`])
    } else lines.push(['URL', `<code>${esc(c.url || c.serverUrl)}</code>`])
    const envKeys = Object.keys(c.env || {})
    if (envKeys.length) lines.push(['Environment', envKeys.map(e => `<code>${esc(e)}</code>`).join(' ')])
    const hKeys = Object.keys(c.headers || {})
    if (hKeys.length) lines.push(['Headers', hKeys.map(e => `<code>${esc(e)}</code>`).join(' ')])

    let statusBlock
    if (!s.enabled) statusBlock = `<div class="notice">Switched off. Its definition is kept by MCP Manager, so ${esc(S.clients[s.src.client])} does not start it. Switch it on to restore it.</div>`
    else if (!res) statusBlock = `<div class="status-line"><span class="muted">Not checked yet.</span><button class="btn small" data-action="check" data-key="${enc(k)}">Check now</button></div>`
    else if (res === 'checking') statusBlock = `<div class="status-line"><span class="spinner"></span><span>Starting the server and listing its tools…</span></div>`
    else if (res.ok)
      statusBlock = `<div class="status-line"><span class="dot ok"></span><span>Connected${res.serverName ? ` to <b>${esc(res.serverName)}</b>${res.serverVersion ? ` ${esc(res.serverVersion)}` : ''}` : ''}</span><span class="muted">${res.durationMs} ms</span><button class="btn small" data-action="check" data-key="${enc(k)}">Check again</button></div>`
    else statusBlock = `<div class="notice err"><b>Could not connect.</b> ${esc(res.error)}</div><div class="status-line"><button class="btn small" data-action="check" data-key="${enc(k)}">Try again</button><button class="btn small" data-action="edit" data-key="${enc(k)}">Edit</button></div>`

    let subs = ''
    if (res && res !== 'checking') {
      if (res.ok) {
        const disabled = new Set(s.disabledTools)
        const toolRows = res.tools.length
          ? res.tools
              .map(
                t => `<div class="tool ${disabled.has(t.name) ? 'off' : ''}">
                <div class="tool-text"><span class="tool-name">${esc(t.name)}</span>${t.description ? `<span class="tool-desc" title="${esc(t.description)}">${esc(t.description)}</span>` : ''}</div>
                ${s.src.supportsToolToggle ? `<button class="switch small" role="switch" aria-checked="${!disabled.has(t.name)}" data-action="toggleTool" data-key="${enc(k)}" data-tool="${enc(t.name)}" aria-label="Tool ${esc(t.name)}"><span></span></button>` : ''}
              </div>`,
              )
              .join('')
          : `<div class="muted pad">This server has no tools.</div>`
        const toolNote = s.src.supportsToolToggle ? '' : `<div class="muted pad small-text">Per-tool switches are available for Claude Code servers (saved as permission deny rules).</div>`
        subs += section(k, 'tools', 'Tools', res.tools.length, toolRows + toolNote, true)
        if (res.resources.length) subs += section(k, 'resources', 'Resources', res.resources.length, res.resources.map(r => `<div class="tool"><div class="tool-text"><span class="tool-name">${esc(r.name || r.uri)}</span><span class="tool-desc">${esc(r.uri)}</span></div></div>`).join(''))
        if (res.prompts.length) subs += section(k, 'prompts', 'Prompts', res.prompts.length, res.prompts.map(p => `<div class="tool"><div class="tool-text"><span class="tool-name">${esc(p.name)}</span>${p.description ? `<span class="tool-desc">${esc(p.description)}</span>` : ''}</div></div>`).join(''))
      }
      subs += section(k, 'log', 'Output log', plural(res.log.length, 'line'), `<pre class="log">${esc(res.log.join('\n') || '(empty)')}</pre>`, !res.ok && res.log.length > 0)
    }

    return `<div class="details">
      ${statusBlock}
      <dl class="kv">${lines.map(([a, b]) => `<dt>${a}</dt><dd>${b}</dd>`).join('')}</dl>
      ${subs}
    </div>`
  }

  function renderBrowse() {
    const r = S.reg
    if (!r.items && !r.loading) loadRegistry()
    const items = r.items || []
    return `
      <div class="toolbar">
        <label class="search">${icon('search', 14)}<input id="regsearch" type="search" placeholder="Search the MCP Registry (press Enter)" value="${esc(r.query)}" aria-label="Search the MCP registry"></label>
      </div>
      <div class="browse-head"><h2>${r.catalog ? 'Popular servers' : `Results for “${esc(r.query)}”`}</h2>${r.catalog ? '<span class="muted">Search to see everything in the official MCP Registry</span>' : ''}</div>
      ${r.error ? `<div class="notice err">${esc(r.error)}</div>` : ''}
      <main class="grid">
        ${items.map((it, i) => renderRegItem(it, i)).join('')}
        ${!r.loading && !items.length ? `<div class="empty">No servers found.</div>` : ''}
      </main>
      ${r.loading ? `<div class="empty"><span class="spinner"></span> Loading…</div>` : ''}
      ${r.cursor && !r.loading ? `<div class="center"><button class="btn" data-action="regMore">Load more</button></div>` : ''}`
  }

  function renderRegItem(it, i) {
    const installed = allServers().some(s => s.name === it.name.split('/').pop())
    return `<article class="reg">
      <div class="reg-head">
        <h3 title="${esc(it.name)}">${esc(it.title)}</h3>
        ${it.version ? `<span class="tag">v${esc(it.version)}</span>` : ''}
      </div>
      <p class="reg-desc">${esc(it.description || 'No description.')}</p>
      <div class="reg-foot">
        ${it.options.length > 1 ? `<select class="reg-opt" data-i="${i}" aria-label="Install option">${it.options.map((o, j) => `<option value="${j}">${esc(o.label)}</option>`).join('')}</select>` : `<span class="muted ellipsis" title="${esc(it.options[0].label)}">${esc(it.options[0].label)}</span>`}
        <div class="reg-btns">
          ${it.repository ? `<button class="icon-btn" data-action="openExternal" data-url="${enc(it.repository)}" title="Open repository" aria-label="Open repository">${icon('external', 14)}</button>` : ''}
          <button class="btn primary small" data-action="install" data-i="${i}">${installed ? 'Add again' : 'Install'}</button>
        </div>
      </div>
    </article>`
  }

  function renderForm() {
    const f = S.form
    const err = f.error ? `<div class="notice err">${esc(f.error)}</div>` : ''
    const hint = f.inputs && f.inputs.length ? `<div class="notice">Fill in: ${f.inputs.map(i => `<code>${esc(i.name)}</code>${i.isRequired ? '' : ' (optional)'}`).join(', ')}${f.inputs.some(i => i.description) ? '<br>' + f.inputs.filter(i => i.description).map(i => `<b>${esc(i.name)}</b>: ${esc(i.description)}`).join('<br>') : ''}</div>` : ''
    const typeBtn = t => `<button class="seg ${f.type === t ? 'active' : ''}" data-action="formType" data-type="${t}" aria-pressed="${f.type === t}">${{ stdio: 'Local · stdio', http: 'HTTP', sse: 'SSE' }[t]}</button>`
    const fields =
      f.mode === 'json'
        ? `<label class="field"><span>Server JSON</span><textarea id="f-json" rows="12" spellcheck="false" placeholder='{ "mcpServers": { "my-server": { "command": "npx", "args": ["-y", "my-mcp"] } } }'>${esc(f.json)}</textarea><small>Paste from a README: <code>{"mcpServers": {...}}</code>, <code>{"servers": {...}}</code> or <code>{"name": {...}}</code>.</small></label>`
        : `
        <label class="field"><span>Name</span><input id="f-name" value="${esc(f.name)}" placeholder="my-server" spellcheck="false" autocomplete="off"></label>
        <div class="field"><span>Type</span><div class="segs" role="group">${typeBtn('stdio')}${typeBtn('http')}${typeBtn('sse')}</div></div>
        ${
          f.type === 'stdio'
            ? `<label class="field"><span>Command</span><input id="f-command" value="${esc(f.command)}" placeholder="npx" spellcheck="false"></label>
               <label class="field"><span>Arguments <small>one per line</small></span><textarea id="f-args" rows="3" spellcheck="false" placeholder="-y&#10;@modelcontextprotocol/server-memory">${esc(f.args)}</textarea></label>
               <label class="field"><span>Environment <small>KEY=value, one per line</small></span><textarea id="f-env" rows="3" spellcheck="false" placeholder="API_KEY=\${env:MY_API_KEY}">${esc(f.env)}</textarea></label>
               <label class="field"><span>Working directory <small>optional</small></span><input id="f-cwd" value="${esc(f.cwd)}" spellcheck="false"></label>`
            : `<label class="field"><span>URL</span><input id="f-url" value="${esc(f.url)}" placeholder="https://example.com/mcp" spellcheck="false"></label>
               <label class="field"><span>Headers <small>Name: value, one per line</small></span><textarea id="f-headers" rows="3" spellcheck="false" placeholder="Authorization: Bearer \${env:TOKEN}">${esc(f.headers)}</textarea></label>`
        }`
    return `
    <div class="form-view">
      <header class="form-top">
        <button class="icon-btn" data-action="cancel" aria-label="Back">${icon('back')}</button>
        <h2>${f.previousName ? `Edit ${esc(f.previousName)}` : 'Add MCP server'}</h2>
      </header>
      ${f.previousName ? '' : `<div class="segs wide" role="group"><button class="seg ${f.mode === 'form' ? 'active' : ''}" data-action="formMode" data-mode="form">Form</button><button class="seg ${f.mode === 'json' ? 'active' : ''}" data-action="formMode" data-mode="json">Paste JSON</button></div>`}
      ${hint}
      <label class="field"><span>Save to</span><select id="f-target" ${f.previousName ? 'disabled' : ''}>${sourceOptions(f.target)}</select>
        <small class="ellipsis">${esc((S.sources.find(s => s.id === f.target) || {}).path || '')}</small></label>
      ${fields}
      ${err}
      <div class="form-actions">
        <button class="btn" data-action="cancel">Cancel</button>
        ${f.mode === 'json' ? `<button class="btn primary" data-action="importJson">Import</button>` : `<button class="btn" data-action="save">Save</button><button class="btn primary" data-action="save" data-check="1">Save and check</button>`}
      </div>
      <p class="muted small-text">Use <code>\${env:NAME}</code> to read secrets from your environment instead of writing them into the file.</p>
    </div>`
  }

  function renderDialog() {
    const d = S.dialog
    return `<div class="overlay" data-action="closeDialog"><div class="dialog" role="dialog" aria-modal="true" aria-label="Copy server">
      <h3>Copy “${esc(d.name)}” to…</h3>
      <label class="field"><span>Client and scope</span><select id="d-target">${sourceOptions(d.target, d.sourceId)}</select></label>
      <label class="field"><span>Name</span><input id="d-name" value="${esc(d.newName)}"></label>
      ${d.error ? `<div class="notice err">${esc(d.error)}</div>` : ''}
      <div class="form-actions"><button class="btn" data-action="closeDialog">Cancel</button><button class="btn primary" data-action="doCopy">Copy</button></div>
    </div></div>`
  }

  // ---------- form helpers ----------
  const lines = t => String(t || '').split(/\r?\n/).map(s => s.trim()).filter(Boolean)
  function kvParse(text, sep) {
    const out = {}
    for (const l of lines(text)) {
      const i = l.indexOf(sep)
      if (i <= 0) throw new Error(`"${l}" needs a ${sep === '=' ? 'KEY=value' : 'Name: value'} form.`)
      out[l.slice(0, i).trim()] = l.slice(i + 1).trim()
    }
    return out
  }
  function formFromConfig(name, config, target, extra) {
    const isRemote = !!(config.url || config.serverUrl) || /http|sse/.test(String(config.type || ''))
    return {
      mode: 'form',
      name,
      target,
      type: isRemote ? (String(config.type) === 'sse' ? 'sse' : 'http') : 'stdio',
      command: config.command || '',
      args: (config.args || []).join('\n'),
      env: Object.entries(config.env || {}).map(([k, v]) => `${k}=${v}`).join('\n'),
      cwd: config.cwd || '',
      url: config.url || config.serverUrl || '',
      headers: Object.entries(config.headers || {}).map(([k, v]) => `${k}: ${v}`).join('\n'),
      json: '',
      extra: extra || {},
      error: null,
    }
  }
  function readForm() {
    const f = S.form
    const v = id => {
      const el = document.getElementById(id)
      return el ? el.value : undefined
    }
    for (const [id, key] of [['f-name', 'name'], ['f-command', 'command'], ['f-args', 'args'], ['f-env', 'env'], ['f-cwd', 'cwd'], ['f-url', 'url'], ['f-headers', 'headers'], ['f-json', 'json'], ['f-target', 'target']]) {
      const val = v(id)
      if (val !== undefined) f[key] = val
    }
  }
  function configFromForm() {
    const f = S.form
    const base = { ...(f.extra || {}) }
    for (const k of ['type', 'command', 'args', 'env', 'cwd', 'url', 'serverUrl', 'headers']) delete base[k]
    if (f.type === 'stdio') {
      const c = { ...base, type: 'stdio', command: f.command.trim(), args: lines(f.args) }
      const env = kvParse(f.env, '=')
      if (Object.keys(env).length) c.env = env
      if (f.cwd.trim()) c.cwd = f.cwd.trim()
      return c
    }
    const c = { ...base, type: f.type, url: f.url.trim() }
    const h = kvParse(f.headers, ':')
    if (Object.keys(h).length) c.headers = h
    return c
  }
  function findServer(k) {
    const [sourceId, name] = k.split('\u0000')
    return allServers().find(s => s.sourceId === sourceId && s.name === name)
  }

  async function loadRegistry(more) {
    const r = S.reg
    r.loading = true
    r.error = null
    if (!more) r.items = r.items || []
    render()
    try {
      const res = await call('registry', { query: r.query, cursor: more ? r.cursor : undefined })
      r.catalog = !!res.catalog
      r.items = more ? [...(r.items || []), ...res.items] : res.items
      r.cursor = res.nextCursor || null
    } catch (e) {
      r.error = `Could not reach the MCP Registry: ${e.message}`
      if (!r.items) r.items = []
    }
    r.loading = false
    render()
  }

  // ---------- events ----------
  app.addEventListener('click', async e => {
    const el = e.target.closest('[data-action]')
    if (!el) {
      if (S.menu) {
        S.menu = null
        render()
      }
      return
    }
    const a = el.dataset.action
    const k = el.dataset.key ? dec(el.dataset.key) : null
    if (a !== 'menu' && S.menu && !el.closest('.menu')) S.menu = null
    switch (a) {
      case 'tab':
        S.tab = el.dataset.tab
        break
      case 'filter':
        S.filter = el.dataset.filter
        persist()
        break
      case 'refresh':
        send('refresh')
        return
      case 'checkAll':
        send('checkAll')
        return
      case 'expand':
        S.expanded.has(k) ? S.expanded.delete(k) : S.expanded.add(k)
        persist()
        break
      case 'sub': {
        const set = S.open[k] || new Set()
        set.has(el.dataset.sub) ? set.delete(el.dataset.sub) : set.add(el.dataset.sub)
        S.open[k] = set
        break
      }
      case 'menu':
        S.menu = S.menu === k ? null : k
        break
      case 'toggle': {
        const s = findServer(k)
        s.enabled = !s.enabled // optimistic
        send('toggle', { sourceId: s.sourceId, name: s.name, enabled: s.enabled })
        break
      }
      case 'toggleTool': {
        const s = findServer(k)
        const tool = dec(el.dataset.tool)
        const src = S.sources.find(x => x.id === s.sourceId)
        const live = src.servers.find(x => x.name === s.name)
        const isOff = live.disabledTools.includes(tool)
        live.disabledTools = isOff ? live.disabledTools.filter(t => t !== tool) : [...live.disabledTools, tool]
        send('toggleTool', { sourceId: s.sourceId, name: s.name, tool, enabled: isOff })
        break
      }
      case 'check': {
        const s = findServer(k)
        S.expanded.add(k)
        send('check', { sourceId: s.sourceId, name: s.name })
        break
      }
      case 'edit': {
        const s = findServer(k)
        S.form = formFromConfig(s.name, s.config, s.sourceId, s.config)
        S.form.previousName = s.name
        break
      }
      case 'copyTo': {
        const s = findServer(k)
        const first = S.sources.find(x => x.id !== s.sourceId)
        S.dialog = { sourceId: s.sourceId, name: s.name, newName: s.name, target: first && first.id, error: null }
        break
      }
      case 'copyJson': {
        const s = findServer(k)
        send('copyText', { text: JSON.stringify({ [s.name]: s.config }, null, 2) })
        break
      }
      case 'remove': {
        const s = findServer(k)
        send('remove', { sourceId: s.sourceId, name: s.name, path: s.src.path })
        break
      }
      case 'openFile':
        send('openFile', { path: dec(el.dataset.path), name: el.dataset.name ? dec(el.dataset.name) : undefined })
        break
      case 'openExternal':
        send('openExternal', { url: dec(el.dataset.url) })
        return
      case 'add': {
        let target = defaultTarget()
        if (el.dataset.targetClient) {
          const s = S.sources.find(x => x.client === el.dataset.targetClient && x.scope !== 'user') || S.sources.find(x => x.client === el.dataset.targetClient)
          if (s) target = s.id
        }
        S.form = formFromConfig('', {}, target)
        break
      }
      case 'install': {
        const it = S.reg.items[+el.dataset.i]
        const sel = document.querySelector(`.reg-opt[data-i="${el.dataset.i}"]`)
        const opt = it.options[sel ? +sel.value : 0]
        const name = (it.name.split('/').pop() || 'server').replace(/[^A-Za-z0-9_.-]/g, '-')
        S.form = formFromConfig(name, opt.config, defaultTarget())
        S.form.inputs = opt.inputs
        break
      }
      case 'regMore':
        loadRegistry(true)
        return
      case 'cancel':
        S.form = null
        break
      case 'formMode':
        readForm()
        S.form.mode = el.dataset.mode
        S.form.error = null
        break
      case 'formType':
        readForm()
        S.form.type = el.dataset.type
        break
      case 'save': {
        readForm()
        const f = S.form
        try {
          const config = configFromForm()
          await call('save', { sourceId: f.target, name: f.name.trim(), config, previousName: f.previousName, check: !!el.dataset.check })
          S.lastTarget = f.target
          persist()
          const k2 = keyOf(f.target, f.name.trim())
          if (el.dataset.check) S.expanded.add(k2)
          S.form = null
          S.tab = 'installed'
        } catch (err) {
          f.error = err.message
        }
        break
      }
      case 'importJson': {
        readForm()
        const f = S.form
        try {
          await call('import', { sourceId: f.target, text: f.json })
          S.lastTarget = f.target
          persist()
          S.form = null
          S.tab = 'installed'
        } catch (err) {
          f.error = err.message
        }
        break
      }
      case 'closeDialog':
        if (e.target !== el) return // clicks inside the dialog bubble to the overlay
        S.dialog = null
        break
      case 'doCopy': {
        const d = S.dialog
        d.target = document.getElementById('d-target').value
        d.newName = document.getElementById('d-name').value.trim()
        try {
          await call('copy', { sourceId: d.sourceId, name: d.name, targetId: d.target, newName: d.newName })
          S.dialog = null
        } catch (err) {
          d.error = err.message
        }
        break
      }
    }
    render()
  })

  app.addEventListener('input', e => {
    if (e.target.id === 'search') {
      S.search = e.target.value
      render()
    }
  })
  app.addEventListener('change', e => {
    if (e.target.id === 'f-target' && S.form) {
      readForm()
      render()
    }
  })
  app.addEventListener('keydown', e => {
    if (e.target.id === 'regsearch' && e.key === 'Enter') {
      S.reg.query = e.target.value
      S.reg.items = null
      S.reg.cursor = null
      loadRegistry()
    }
    if (e.key === 'Escape') {
      if (S.dialog) S.dialog = null
      else if (S.menu) S.menu = null
      else if (S.form) S.form = null
      else return
      render()
    }
  })

  window.addEventListener('message', ({ data: m }) => {
    switch (m.type) {
      case 'state':
        S.sources = m.sources
        S.status = m.status
        S.clients = m.clients
        S.workspace = m.workspace
        S.loaded = true
        S.error = null
        break
      case 'status':
        if (m.status == null) delete S.status[m.key]
        else S.status[m.key] = m.status
        break
      case 'reply': {
        const w = waiting.get(m.id)
        if (w) {
          waiting.delete(m.id)
          m.ok ? w.resolve(m.value) : w.reject(new Error(m.error))
        }
        return
      }
      case 'error':
        S.error = m.message
        break
      case 'showAdd':
        S.tab = 'installed'
        S.form = formFromConfig('', {}, defaultTarget())
        break
    }
    // Don't wipe what the person is typing in a form.
    if (S.form && m.type !== 'showAdd') return
    render()
  })

  render()
  send('ready')
})()
