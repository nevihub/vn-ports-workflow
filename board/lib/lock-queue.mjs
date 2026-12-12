// Fair FIFO queue next to a machine-wide lock file (VN-Ports lock queue v1).
// Canonical copy: VN-Ports/board/lib/lock-queue.mjs. Games copy it byte for byte (mahoyo: scripts/lib/lock-queue.mjs)
// because their worktrees cannot import ../board. Node built-ins only.
//
// Layout: `timing.lock` (the lock, owner pid) gets a sibling directory `timing.queue/` with one JSON file per waiter,
// named `<enqueuedAt, 15 digits>-<id>.json`. Each waiter writes and removes only its own file, so waiters never
// overwrite each other; any process may delete another's file once it is dead.
//   entry = { id, key, label, priority: 'quick'|'long', pid, enqueuedAt, seenAt, parkedUntil? }
// Rules:
//   - A waiter may take the lock only when it is first among live waiters of the highest priority class present
//     (all quick before any long; FIFO by enqueuedAt inside a class). Steady quick traffic can starve long runs by
//     design: long runs yield by running in chunks that each re-enter the queue.
//   - Live = an unparked entry whose pid is alive AND whose seenAt is fresh (waiters refresh it while they poll; a
//     recycled pid cannot keep a dead waiter at the head), or a parked entry inside its grace window.
//   - A caller that gives up (exit 75) parks its entry: it keeps its place for `graceMs` so a blind retry loop (every
//     30-60 s) that comes back under the same `key` reclaims the same place instead of losing it to luck.
import { existsSync, mkdirSync, readdirSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { randomBytes } from 'node:crypto'

export const PRIORITIES = ['quick', 'long']
export const DEFAULT_GRACE_MS = 180_000
export const DEFAULT_STALE_MS = 120_000
export const DEFAULT_POLL_MS = 2000

export const queueDirFor = lockFile => `${String(lockFile).replace(/\.lock$/, '')}.queue`

export function pidAlive (pid) {
  if (!Number.isInteger(pid) || pid <= 0) return false
  try { process.kill(pid, 0); return true } catch (error) { return error.code === 'EPERM' }
}

const nameOf = e => `${String(e.enqueuedAt).padStart(15, '0')}-${e.id}.json`

// Windows reports EPERM/EACCES/EBUSY on a rename while another process (a scanner, a poller) has the target open for a
// moment: retry a few times with a short backoff, then give up with the original error.
export function renameRetry (from, to, { tries = 8, rename = renameSync } = {}) {
  for (let i = 0; ; i++) {
    try { return rename(from, to) } catch (error) {
      if (i >= tries - 1 || !['EPERM', 'EACCES', 'EBUSY'].includes(error.code)) throw error
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, Math.min(10 * 2 ** i, 120))
    }
  }
}

function write (dir, entry) {
  const file = join(dir, nameOf(entry))
  // pid + random: two writers of one entry (a refresh and a park, or a reclaim by another process) never share a temp file.
  const tmp = join(dir, `.${entry.id}.${process.pid}.${randomBytes(3).toString('hex')}.tmp`)
  const { file: _drop, ...data } = entry
  writeFileSync(tmp, JSON.stringify(data) + '\n')
  try { renameRetry(tmp, file) } catch (error) { rmSync(tmp, { force: true }); throw error }
  return file
}

// Every entry file in the folder, parsed. A file that does not parse is ignored (it may be mid-write) unless it is
// old, when `junk` lists it for pruning.
export function readEntries (dir, { now = Date.now() } = {}) {
  let names = []
  try { names = readdirSync(dir).filter(n => n.endsWith('.json') && !n.startsWith('.')) } catch { return { entries: [], junk: [] } }
  const entries = []
  const junk = []
  for (const name of names) {
    const file = join(dir, name)
    try {
      const e = JSON.parse(readFileSync(file, 'utf8'))
      if (e && typeof e.id === 'string' && Number.isFinite(e.enqueuedAt)) { entries.push({ ...e, file }); continue }
    } catch {}
    try { if (now - statSync(file).mtimeMs > 10_000) junk.push(file) } catch {}
  }
  return { entries, junk }
}

export function isLive (e, { now = Date.now(), alive = pidAlive, staleMs = DEFAULT_STALE_MS } = {}) {
  if (Number.isFinite(e.parkedUntil)) return e.parkedUntil > now
  return alive(e.pid) && now - (e.seenAt ?? e.enqueuedAt) <= staleMs
}

const rank = e => { const i = PRIORITIES.indexOf(e.priority); return i < 0 ? PRIORITIES.length : i }
export const order = entries => [...entries].sort((a, b) => rank(a) - rank(b) || a.enqueuedAt - b.enqueuedAt || a.id.localeCompare(b.id))

// Live waiters in turn order. `prune` (default) deletes dead entries; the read-only view passes prune: false.
export function list (dir, { now = Date.now(), alive = pidAlive, staleMs = DEFAULT_STALE_MS, prune = true } = {}) {
  const { entries, junk } = readEntries(dir, { now })
  const live = []
  for (const e of entries) {
    if (isLive(e, { now, alive, staleMs })) live.push(e)
    else if (prune) rmSync(e.file, { force: true })
  }
  if (prune) for (const f of junk) rmSync(f, { force: true })
  return order(live)
}

// Join the queue (or take back a place parked under the same key). Returns the waiter's entry handle.
export function enqueue (dir, { key, label = key, priority = 'quick', pid = process.pid, now = Date.now(), alive = pidAlive,
  staleMs = DEFAULT_STALE_MS, id = randomBytes(4).toString('hex') } = {}) {
  if (!PRIORITIES.includes(priority)) throw new Error(`priority must be ${PRIORITIES.join(' or ')}`)
  mkdirSync(dir, { recursive: true })
  const { entries } = readEntries(dir, { now })
  const same = order(entries.filter(e => e.key === key && Number.isFinite(e.parkedUntil) && isLive(e, { now, alive, staleMs })))[0]
  const entry = same
    ? { id: same.id, key, label, priority, pid, enqueuedAt: same.enqueuedAt, seenAt: now, reclaimed: true }
    : { id, key, label, priority, pid, enqueuedAt: now, seenAt: now }
  entry.file = write(dir, entry)
  return entry
}

// Waiters call this every poll: it proves the waiter is alive and re-creates the file if another process pruned it.
export function refresh (dir, entry, { now = Date.now() } = {}) {
  entry.seenAt = now
  delete entry.parkedUntil
  entry.file = write(dir, entry)
  return entry
}

export function leave (entry) { try { rmSync(entry.file, { force: true }) } catch {} }

// The caller stops waiting (exit 75): keep the place for graceMs so a retry under the same key reclaims it.
export function park (dir, entry, { now = Date.now(), graceMs = DEFAULT_GRACE_MS } = {}) {
  entry.parkedUntil = now + graceMs
  entry.file = write(dir, entry)
  return entry
}

// Wait for the turn, then run tryAcquire() (the real lock: returns { ok, holder, ... }). The lock is only attempted
// by the head of the queue. waitMs 0 = one look, then park and return { ok: false } like the old exit-75 behaviour.
export async function acquireInQueue ({ dir, tryAcquire, holderOf = () => null, key, label, priority = 'quick', waitMs = 0,
  pollMs = DEFAULT_POLL_MS, graceMs = DEFAULT_GRACE_MS, staleMs = DEFAULT_STALE_MS, alive = pidAlive, pid = process.pid,
  now = Date.now, sleep = ms => new Promise(r => setTimeout(r, ms)), onWait = null } = {}) {
  const began = now()
  const entry = enqueue(dir, { key, label, priority, pid, now: began, alive, staleMs })
  try {
    let holder = null
    for (;;) {
      const t = now()
      refresh(dir, entry, { now: t })
      const turn = list(dir, { now: t, alive, staleMs })
      if (turn[0]?.id === entry.id) {
        const got = tryAcquire()
        if (got.ok) { leave(entry); return { ...got, queued: true, waitedMs: t - began, reclaimed: Boolean(entry.reclaimed) } }
        holder = got.holder
      }
      const ahead = turn.slice(0, Math.max(0, turn.findIndex(e => e.id === entry.id)))
      if (t - began >= waitMs) {
        park(dir, entry, { now: t, graceMs })
        return { ok: false, holder: holder ?? holderOf(), ahead, queued: true, waitedMs: t - began, entry }
      }
      onWait?.({ ahead, holder: holder ?? holderOf(), waitedMs: t - began })
      await sleep(pollMs)
    }
  } catch (error) {
    // A throw from tryAcquire/refresh/list must not leave this waiter at the head of the queue until its pid dies.
    leave(entry)
    throw error
  }
}

// Read-only picture for `issue locks`: the holder and every queue file, with liveness, never writing or pruning.
export function describe ({ dir, name = 'timing', now = Date.now(), alive = pidAlive, staleMs = DEFAULT_STALE_MS } = {}) {
  const lockFile = join(dir, `${name}.lock`)
  let holder = null
  try { const h = JSON.parse(readFileSync(lockFile, 'utf8')); if (Number.isInteger(h?.pid)) holder = { ...h, alive: alive(h.pid) } } catch {}
  const { entries } = readEntries(join(dir, `${name}.queue`), { now })
  const live = entries.filter(e => isLive(e, { now, alive, staleMs }))
  const dead = entries.filter(e => !live.includes(e))
  return { lockFile, exists: existsSync(lockFile), holder, queue: order(live), dead }
}
