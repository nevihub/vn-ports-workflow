#!/usr/bin/env node
// Shared live ticket board for every VN port in this folder (projects.json) - `npm run board` here, or
// `npm run board` inside a project (a thin wrapper that opens this board on that project).
//
//   node board.mjs [--project <id>]   make sure the little local server runs (127.0.0.1:5461+), then open the browser
//   node board.mjs --once             write a static snapshot (all projects) to state/board.html and open it
//   node board.mjs --stop             stop the server
//   node board.mjs --serve            run the server in the foreground (debugging; the default spawns this detached)
//   node board.mjs --no-open          do not open a browser
//
// The server is read-only: it serves /, /projects.json, /data.json?p=<id>, /health and POST /shutdown (that one only with
// the per-process token in state/board-server.json, and never through the phone tunnel or any proxy). No CORS headers. It never serves game data: it reads each project's
// docs/BACKLOG.md and HANDOFF.md/STATUS.md, plus every other checkout's ledger (git worktrees, read-only), so in-flight
// claims in other copies are visible. Port 5461 first: the phone tunnel (board.example.com) points there.
// State: state/board-server.json (ignored). Page: board-page.html. Ledger maths: lib/ledger.mjs.
import { spawn } from 'node:child_process'
import { createServer } from 'node:http'
import { randomBytes, timingSafeEqual } from 'node:crypto'
import { mkdirSync, readdirSync, readFileSync, statSync, unlinkSync, writeFileSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { claimWorktree, history, summarise } from './lib/ledger.mjs'
import { leaseHours, staleClaim } from './lib/lease.mjs'
import { needsPremise, parsePremise } from './lib/premise.mjs'
import { refreshGitStatus, summarizeMaintainer } from './lib/maintainer.mjs'
import { refreshWorktrees } from './lib/worktrees.mjs'
import { oracleFindingsAsync } from './lib/oracles.mjs'
import { read as readChannel } from './lib/channel.mjs'
import { recentLessons } from './lib/knowledge.mjs'
import { loadProjects } from './lib/projects.mjs'
import { syncSummary } from './lib/operations.mjs'
import { cachedPage } from './lib/page-cache.mjs'
import { completeAudit, loadProjectState, projectGoal, waitStates } from './lib/project-state.mjs'

const SELF = fileURLToPath(import.meta.url)
const HERE = dirname(SELF)
const syncHealth = () => memo('sync-health', 30000, () => syncSummary(join(HERE, '..', '.public-sync', 'state.json')))
const PAGE_PATH = join(HERE, 'board-page.html')
const APP = 'vn-ports-board'
const PORTS = [5461, 5462, 5463, 5464, 5465, 5466, 5467, 5468]
// Waiting claimed cards leave "in progress": waits on the user count as "for you", waits on tickets as "waiting".
const waitSummary = (s, waits) => {
  const user = [...waits.values()].filter(w => w.user).length
  const waiting = waits.size - user
  return { ...s, claimed: s.claimed - waits.size, user: s.user + user, waiting }
}
const outDir = join(HERE, 'state')
const statePath = join(outDir, 'board-server.json')
const oncePath = join(outDir, 'board.html')
const args = process.argv.slice(2)
const argValue = name => { const i = args.indexOf(name); return i >= 0 ? args[i + 1] ?? null : null }
const sleep = ms => new Promise(r => setTimeout(r, ms))
// Display caches, switched on only inside the running board server (serve()). The CLI, --once and every judge
// (issue done, audit, oracle-lock) never use them: they hash the checkers and read the ledgers fresh.
let serverCaches = false
const oracleCache = new Map()
const memos = new Map()
const memo = (key, ms, fn) => {
  if (!serverCaches) return fn()
  const now = Date.now()
  const hit = memos.get(key)
  if (hit && now - hit.at < ms) return hit.value
  const value = fn()
  memos.set(key, { at: now, value })
  return value
}
// The server restarts itself when its code changes (board.mjs or anything in lib/).
const codeMtime = () => Math.max(statSync(SELF).mtimeMs, ...readdirSync(join(HERE, 'lib')).map(f => statSync(join(HERE, 'lib', f)).mtimeMs))

const fnv = s => {
  let h = 0x811c9dc5
  for (let i = 0; i < s.length; i++) { h ^= s.charCodeAt(i); h = Math.imul(h, 0x01000193) }
  return (h >>> 0).toString(16)
}
const readText = p => { try { return readFileSync(p, 'utf8') } catch { return null } }

export { loadProjects }

// The only mutating route is POST /shutdown. It needs the random per-process token the server writes to
// state/board-server.json (only local files can read it) and is refused through the phone tunnel or any proxy,
// which add one of these headers. Separated for tests: the read-only routes never check this.
const PROXY_HEADERS = ['cf-connecting-ip', 'x-forwarded-for', 'forwarded', 'x-real-ip']
export function shutdownAllowed (req, token) {
  if (req.method !== 'POST' || !token) return false
  if (PROXY_HEADERS.some(h => req.headers[h] !== undefined)) return false
  const a = Buffer.from(String(req.headers['x-board-token'] ?? '')), b = Buffer.from(String(token))
  return a.length === b.length && timingSafeEqual(a, b)
}

const grabFrom = (root, spec, key) => {
  if (!spec?.file || !spec[key]) return null
  const text = readText(join(root, spec.file))
  return text?.match(new RegExp(spec[key], 'i'))?.[1]?.trim() ?? null
}

// Everything the page needs for one project, as plain JSON.
export function collect (project, { now = Date.now() } = {}) {
  const base = { type: 'data', id: project.id, name: project.name, full: project.full ?? null, rootPath: project.root,
    lanes: project.lanes ?? {}, prompt: project.prompt ?? null, generatedAt: new Date(now).toISOString(),
    localPlay: project.localPlay ?? null }
  const live = project.live && project.root ? grabFrom(project.root, project.live, 'regex') : null
  const state = loadProjectState(project, { now, boardStatusCache: true })
  const md = state.md
  if (!state.hasLedger) {
    const fb = project.fallback
    const fbProgress = project.root ? grabFrom(project.root, fb, 'progress') : null
    const fbPlayable = project.root ? grabFrom(project.root, fb, 'playable') : null
    return { ...base, hasLedger: false, found: Boolean(project.root), live, items: [], summary: summarise([]),
      timeline: null, history: [], overall: fbProgress ? Math.round(Number(fbProgress)) : null, overallSource: fbProgress ? 'status file' : null,
      playable: fbPlayable ? { text: fbPlayable, yes: /^yes$/i.test(fbPlayable) } : (fb?.playableIfLive && live ? { text: 'yes', yes: true } : null),
      version: fnv(`${project.id}|none|${live}|${fbProgress}|${fbPlayable}|${project.localPlay ?? ''}`) }
  }
  const lines = md.split('\n')
  const parsed = state.items
  const wt = state.worktrees
  const { claims, ghosts } = state
  const goal = projectGoal(state)
  const hhmm = ms => new Date(ms).toLocaleTimeString('sv-SE', { hour: '2-digit', minute: '2-digit' })
  const commitAt = commit => (commit ? wt.commits.get(String(commit).slice(0, 7)) ?? null : null)
  const enrich = (it, claim, raw) => {
    const state = claim ? claim.state : it.state
    const pick = k => (claim ? (claim[k] ?? it[k]) : it[k])
    let time = pick('time')
    const date = pick('date')
    const commit = pick('commit')
    let at = date && time ? Date.parse(`${date}T${time}:00`) : (date ? Date.parse(`${date}T00:00:00`) : null)
    if (state === 'done' && !time && commit) {
      const ms = commitAt(commit)
      if (ms) { at = ms; time = hhmm(ms) }
    }
    const stale = state === 'claimed' ? staleClaim({ state, date, time: pick('time'), progressAt: pick('progressAt'), aliveAt: pick('aliveAt'), notes: it.notes }, { now, hours: leaseHours(project) }) : null
    const staleHours = stale?.quietHours ?? null
    const body = raw ? raw.slice(1).filter(l => l.trim() && !/^\**([A-Za-z]+)\**:/.test(l) && !/^\s*-\s+/.test(l)).join(' ') : ''
    return {
      id: it.id, lane: it.lane, title: it.title, plain: it.plain, prio: it.prio, impact: it.impact, worth: it.worth,
      progress: pick('progress'), percent: pick('percent'), doing: pick('doing'), state, type: it.type,
      owner: pick('owner'), date, time, at, commit, reason: pick('reason'), gate: it.gate, notes: it.notes, body: body || null,
      note: pick('note'), created: pick('created'), createdBy: pick('createdBy'), model: pick('model'),
      result: pick('result'), before: pick('before'), after: pick('after'), evidence: pick('evidence'), waiver: pick('waiver'),
      unblock: pick('unblock'), related: pick('related') ?? [], topics: pick('topics') ?? [],
      blockedAt: pick('blockedAt'), reviewed: pick('reviewed'), leaseHours: leaseHours(project),
      premise: parsePremise(pick('premise')), premiseNeeded: needsPremise(it),
      tickets: it.tickets, weight: it.weight, playableStage: it.playableStage, hasStatus: it.hasStatus, staleHours,
      needs: pick('needs') ?? [], agents: it.agents ?? null, proof: it.proof ?? null, eta: pick('eta'),
    }
  }
  const items = parsed.map(it => {
    const raw = lines.slice(it.start, it.end)
    const claim = claims.get(it.id) ?? null
    const out = enrich(it, claim, raw)
    out.worktree = claim ? claim.worktree : (it.state === 'claimed' ? claimWorktree(it.owner, wt.porcelain) : null)
    out.branch = claim?.branch ?? null
    out.notMerged = Boolean(claim)
    // A worktree's progress/block lines change without touching this ledger; hash them too or the card never redraws.
    out.v = fnv(raw.join('\n') + (claim ? `|x:${out.state}|${out.owner}|${claim.percent ?? ''}|${claim.progressAt ?? ''}|${claim.aliveAt ?? ''}|${claim.premise ?? ''}|${claim.blockedAt ?? ''}|${claim.reason ?? ''}` : '') + (out.staleHours ? `|s${out.staleHours}` : ''))
    return out
  })
  for (const g of ghosts) {
    const out = enrich(g, null, null)
    Object.assign(out, { worktree: g.worktree, branch: g.branch, notMerged: true, ghost: true, v: fnv(`elsewhere|${g.worktree}|${g.raw ?? ''}`) })
    items.push(out)
  }
  // Claimed cards that wait on another ticket or on the user show as waiting, not working.
  const waits = waitStates(items)
  for (const it of items) {
    const w = waits.get(it.id)
    if (!w) continue
    it.waitOn = w.on
    it.waitUser = w.user
    it.v = fnv(`${it.v}|w:${w.on}`)
  }
  const tl = goal.timeline
  const hasTimeline = tl.stages.length > 0
  // read() returns oldest first and keeps the newest `limit`, so the short lists are the tails of the long ones.
  const projectMsgs = readChannel(project.id, { limit: 200 })
  const allMsgs = readChannel('all', { limit: 200 })
  const messages = [...projectMsgs.slice(-30), ...allMsgs.slice(-10)].sort((a, b) => b.at - a.at).slice(0, 30)
  const recoveryMessages = [...projectMsgs, ...allMsgs].sort((a, b) => b.at - a.at)
  const auditState = { ...state, effective: items }
  const { findings: attention, plans: recovery } = completeAudit(auditState, { project, messages: recoveryMessages, lessons: memo('lessons200', 2000, () => recentLessons(200)), now,
    oracleFindingsOverride: serverCaches ? oracleCache.get(project.id) : undefined })
  const fbProgress = hasTimeline ? null : grabFrom(project.root, project.fallback, 'progress')
  const fbPlayable = grabFrom(project.root, project.fallback, 'playable')
  const playable = tl.playable
    ? { text: tl.playable.yes ? 'yes' : 'not yet', yes: tl.playable.yes, missing: tl.playable.missing, stage: tl.playable.stage }
    : (fbPlayable ? { text: fbPlayable, yes: /^yes$/i.test(fbPlayable) } : null)
  const maintainer = { ...summarizeMaintainer({ items, messages }), dirty: state.dirty, worktrees: wt.sources.map(s => s.name) }
  return {
    ...base, hasLedger: true, found: true, live,
    pageVersion: cachedPage(PAGE_PATH).version,
    version: fnv(items.map(i => i.v).join(':') + `|${live}|${project.localPlay ?? ''}|${attention.map(a => a.code + a.id).join()}|${messages[0]?.at ?? 0}|${JSON.stringify(recovery)}|${JSON.stringify(maintainer)}`),
    overall: hasTimeline ? tl.overall : (fbProgress ? Number(fbProgress) : null),
    overallSource: hasTimeline ? 'timeline' : (fbProgress ? 'handoff' : null),
    playable,
    summary: waitSummary(summarise(items), waits),
    timeline: hasTimeline ? tl : null,
    history: history(items),
    attention,
    messages,
    recovery,
    maintainer,
    ready: goal.ready.map(i => i.id),
    combos: goal.combos,
    order: goal.order,
    items: items.filter(i => i.lane !== 'S'),
  }
}

// Newest agent-channel messages across every game (and the all-ports channel) for the All ports view.
export function allMessages (limit = 15) {
  return [...loadProjects().map(p => p.id), 'all'].flatMap(c => readChannel(c, { limit })).sort((a, b) => b.at - a.at).slice(0, limit)
}

export function overview (projects, collector = collect) {
  return projects.map(p => {
    let d
    try { d = collector(p) } catch (e) { return { id: p.id, name: p.name, error: String(e) } }
    const here = d.timeline?.stages.find(s => s.id === d.timeline.here) ?? null
    return { id: p.id, name: p.name, full: p.full ?? null, found: d.found, hasLedger: d.hasLedger, overall: d.overall,
      overallSource: d.overallSource, playable: d.playable, live: d.live, localPlay: d.localPlay ?? null, summary: d.summary,
      attention: (d.attention ?? []).filter(f => f.level !== 'info').length, ready: (d.ready ?? []).length,
      maintainer: d.maintainer ? { merge: d.maintainer.mergeQueue.length, ghosts: d.maintainer.ghosts.length,
        stale: d.maintainer.stale.length, dirty: d.maintainer.dirty.count, lastSweepAt: d.maintainer.lastSweepAt,
        thinking: d.maintainer.thinking.slice(0, 1) } : null,
      here: here ? { id: here.id, title: here.title, percent: here.percent } : null, version: d.version, ...glance(d) }
  })
}

// What the All-ports view draws per game: the stage track, what waits on the user, who is working, what closed today.
export function glance (d, today = new Date().toLocaleDateString('en-CA', { timeZone: 'America/Chicago' })) {
  const items = d.items ?? []
  const text = i => i.plain ?? i.title ?? ''
  const live = i => i.state !== 'done' && i.state !== 'dropped'
  return {
    stages: (d.timeline?.stages ?? []).map(s => ({ id: s.id, title: s.title, state: s.state, percent: s.percent,
      playable: Boolean(s.playableStage), here: s.id === d.timeline.here })),
    you: items.filter(i => live(i) && (i.lane === 'U' || (i.state === 'claimed' && i.waitUser)))
      .map(i => ({ id: i.id, text: text(i), prio: i.prio ?? null })),
    working: items.filter(i => i.state === 'claimed' && !i.waitUser && !i.waitOn)
      .map(i => ({ id: i.id, text: text(i), model: i.model ?? null, owner: i.owner ?? null, percent: i.percent ?? null, stale: Boolean(i.staleHours) })),
    doneToday: items.filter(i => i.state === 'done' && i.date === today).map(i => ({ id: i.id, text: text(i) }))
  }
}

const page = data => {
  const { shell, version } = cachedPage(PAGE_PATH)
  const pv = `<script>window.__PAGE_V__ = "${version}"</script>`
  const tag = data ? `<script>window.__BOARD__ = ${JSON.stringify(data).replace(/</g, '\\u003c')}</script>` : ''
  return shell.replace('<!-- __PAGE_V__ -->', () => pv).replace('<!-- __BOARD_DATA__ -->', () => tag)
}

async function health (port) {
  try {
    const r = await fetch(`http://127.0.0.1:${port}/health`, { signal: AbortSignal.timeout(700) })
    if (!r.ok) return null
    const j = await r.json()
    return j.app ? j : null
  } catch { return null }
}

async function findServer ({ any = false } = {}) {
  try {
    const st = JSON.parse(readFileSync(statePath, 'utf8'))
    const h = await health(st.port)
    if (h && (any || h.app === APP)) return { ...st, ...h }
  } catch {}
  for (const p of PORTS) {
    const h = await health(p)
    if (h && (any || h.app === APP)) return { port: p, ...h }
  }
  return null
}

// POST only, with the per-process token the server wrote to state/board-server.json (x-board: yes is for an old board
// still running from before the token existed).
async function stopAt (port, token) {
  try { await fetch(`http://127.0.0.1:${port}/shutdown`, { method: 'POST', headers: { 'x-board': 'yes', ...(token ? { 'x-board-token': token } : {}) } }) } catch {}
  for (let i = 0; i < 30; i++) {
    if (!(await health(port))) return true
    await sleep(100)
  }
  return false
}

async function stopServer (quiet) {
  const found = await findServer()
  if (!found) {
    if (!quiet) console.log('board: not running')
    return false
  }
  const stopped = await stopAt(found.port, found.token)
  if (!stopped) {
    // Refused (403: it was started from another checkout, so we lack its token) or still alive: say so, change nothing.
    console.error(`board: could not stop the board on :${found.port} (pid ${found.pid ?? '?'}); it refused or is still running. It was probably started from another checkout, so its token is not in this state file. Stop it from that checkout (node board.mjs --stop) or end that pid yourself.`)
    return false
  }
  try { unlinkSync(statePath) } catch {}
  if (!quiet) console.log(`board: stopped (:${found.port})`)
  return true
}

function spawnServer () {
  const child = spawn(process.execPath, [SELF, '--serve'], {
    cwd: HERE, detached: true, stdio: 'ignore', windowsHide: true, env: { ...process.env, BOARD_CHILD: '1' },
  })
  child.unref()
}

async function openUrl (target) {
  if (process.platform === 'win32') {
    try {
      spawn('cmd', ['/c', 'start', '', `"${target}"`], { windowsHide: true, detached: true, stdio: 'ignore' }).unref()
      return
    } catch {}
  }
  console.log(`open: ${target}`)
}

function serve () {
  const startedAt = Date.now()
  const scriptMtime = codeMtime()
  serverCaches = true
  const collectCached = p => memo(`collect:${p.id}`, 2000, () => collect(p))
  let currentPort = 0
  const bye = () => {
    try {
      const st = JSON.parse(readFileSync(statePath, 'utf8'))
      if (st.port === currentPort) unlinkSync(statePath)
    } catch {}
    process.exit(0)
  }
  // Shutdown needs a random per-process token (written to state/board-server.json, which only local files can read).
  const token = randomBytes(24).toString('hex')
  const handle = (req, res) => {
    const send = (code, type, body) => {
      res.writeHead(code, { 'Content-Type': type, 'Cache-Control': 'no-store' })
      res.end(body)
    }
    let url
    try { url = new URL(req.url ?? '/', 'http://127.0.0.1') } catch { return send(400, 'text/plain', 'bad request') }
    if (url.pathname === '/health') {
      return send(200, 'application/json', JSON.stringify({ app: APP, pid: process.pid, startedAt, scriptMtime }))
    }
    if (url.pathname === '/shutdown') {
      if (req.method !== 'POST') return send(405, 'text/plain', 'POST only')
      if (!shutdownAllowed(req, token)) return send(403, 'text/plain', 'forbidden')
      send(200, 'application/json', '{"ok":true}')
      return setTimeout(bye, 60)
    }
    if (url.pathname === '/projects.json') {
      const list = overview(loadProjects(), collectCached)
      return send(200, 'application/json', JSON.stringify({ type: 'overview', sync: syncHealth(), pageVersion: cachedPage(PAGE_PATH).version, projects: list, lessons: memo('lessons30', 2000, () => recentLessons(30)), messages: allMessages() }))
    }
    if (url.pathname === '/data.json') {
      const projects = loadProjects()
      const p = projects.find(x => x.id === url.searchParams.get('p')) ?? projects[0]
      return send(200, 'application/json', JSON.stringify(collectCached(p)))
    }
    if (url.pathname === '/' || url.pathname === '/index.html') return send(200, 'text/html; charset=utf-8', page(null))
    send(404, 'text/plain', 'not found')
  }
  const handler = (req, res) => {
    try { handle(req, res) } catch (e) {
      console.error('board: request failed:', e)
      if (!res.headersSent) res.writeHead(500, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' })
      res.end(JSON.stringify({ error: 'internal error' }))
    }
  }
  const tryListen = i => {
    if (i >= PORTS.length) {
      console.error(`board: no free port in ${PORTS[0]}..${PORTS[PORTS.length - 1]}`)
      process.exit(1)
    }
    const port = PORTS[i]
    const server = createServer(handler)
    server.once('error', e => {
      if (e.code === 'EADDRINUSE') tryListen(i + 1)
      else { console.error('board:', e.message); process.exit(1) }
    })
    server.listen(port, '127.0.0.1', () => {
      currentPort = port
      try {
        mkdirSync(outDir, { recursive: true })
        writeFileSync(statePath, JSON.stringify({ app: APP, port, pid: process.pid, startedAt, scriptMtime, token }), { mode: 0o600 })
      } catch {}
      console.log(`board server: http://127.0.0.1:${port}${process.env.BOARD_CHILD ? '' : '  (Ctrl-C stops it)'}`)
    })
  }
  process.on('SIGINT', bye)
  // Keep the git caches (15 s) and the checker-lock display findings warm in the background so requests never run git
  // or hash the checkers themselves.
  const warm = async () => {
    for (const p of loadProjects()) {
      if (!p.root) continue
      await Promise.all([refreshWorktrees(p.root), refreshGitStatus(p.root),
        // A failed read keeps the last good answer; collect() falls back to the synchronous check until the first one lands.
        oracleFindingsAsync(p).then(f => oracleCache.set(p.id, f))]).catch(() => {})
    }
    setTimeout(warm, 10000).unref()
  }
  warm()
  tryListen(0)
}

async function main () {
  const scriptMtime = codeMtime()
  // A per-project board (the old copies) still holding 5461 is replaced by this shared one.
  const first = await health(PORTS[0])
  if (first && first.app !== APP) {
    console.log(`board: replacing the old ${first.app} on :${PORTS[0]}`)
    if (!(await stopAt(PORTS[0]))) {
      console.error(`board: the old ${first.app} on :${PORTS[0]} would not stop; stop it yourself, then run again`)
      process.exit(1)
    }
  }
  const existing = await findServer()
  let port = null
  if (existing && existing.scriptMtime === scriptMtime) port = existing.port
  else if (existing) {
    console.log('board: restarting (the script changed)')
    if (!(await stopServer(true))) process.exit(1)
  }
  if (!port) {
    spawnServer()
    for (let i = 0; i < 50 && !port; i++) {
      await sleep(100)
      const f = await findServer()
      if (f) port = f.port
    }
  }
  if (!port) {
    console.error('board: server did not come up')
    process.exit(1)
  }
  const proj = argValue('--project')
  const url = `http://127.0.0.1:${port}/${proj ? `#p=${encodeURIComponent(proj)}` : ''}`
  console.log(`board: ${url}`)
  console.log('live: it refreshes itself; stop with: node board.mjs --stop')
  if (!args.includes('--no-open')) await openUrl(url)
}

const isMain = process.argv[1] && resolve(process.argv[1]) === SELF
if (isMain) {
  if (args.includes('--serve')) serve()
  else if (args.includes('--stop')) await stopServer(false)
  else if (args.includes('--once')) {
    const projects = loadProjects()
    const snapshot = { type: 'snapshot', sync: syncHealth(), projects: overview(projects), lessons: recentLessons(30), messages: allMessages(), data: Object.fromEntries(projects.map(p => [p.id, collect(p)])) }
    mkdirSync(outDir, { recursive: true })
    writeFileSync(oncePath, page(snapshot))
    console.log(`board snapshot: ${oncePath}`)
    if (!args.includes('--no-open')) await openUrl(oncePath)
  } else await main()
}
