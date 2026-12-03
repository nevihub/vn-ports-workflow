// Checker lock: the files that judge the work (firewalls, verifiers, proof harnesses, progress checklists) are hashed
// into VN-Ports/oracles.lock.json (tracked by the root repo, outside every game repo). The audit flags any checker
// that changed since the lock, so an agent cannot quietly pass by loosening its own test (the MW2 decompilation
// agents kept editing the comparison script to skip their functions). Only the user re-locks
// (`npm run issue -- oracle-lock --by user`), and every re-lock is posted to the agent channel and shown on the board.
// Patterns per game in projects.json "oracles": paths relative to the game folder or absolute; `*` matches within
// the last path segment only.
import { createHash } from 'node:crypto'
import { readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs'
import { readFile } from 'node:fs/promises'
import { basename, dirname, isAbsolute, join } from 'node:path'
import { mapLimit } from './async-pool.mjs'
import { checkoutBranch, checkoutBranchAsync, offDefaultFinding } from './git-branch.mjs'
import { VN_ROOT } from './knowledge.mjs'

export const LOCK_FILE = join(VN_ROOT, 'oracles.lock.json')
const RECENT_MS = 24 * 3600_000

const hash = p => createHash('sha256').update(readFileSync(p)).digest('hex').slice(0, 16)
const norm = p => p.replace(/\\/g, '/')

const isFile = p => { try { return statSync(p).isFile() } catch { return false } }

// Only regular files: a directory that matches a pattern (or is named literally) would throw EISDIR when hashed.
export function expand (patterns, root) {
  const files = new Set()
  for (const pat of patterns ?? []) {
    const full = norm(isAbsolute(pat) ? pat : join(root, pat))
    const dir = dirname(full), base = basename(full)
    if (!base.includes('*')) { if (isFile(full)) files.add(full); continue }
    const re = new RegExp(`^${base.split('*').map(s => s.replace(/[.+?^${}()|[\]\\]/g, '\\$&')).join('.*')}$`, 'i')
    let names = []
    try { names = readdirSync(dir, { withFileTypes: true }) } catch {}
    for (const d of names) if (re.test(d.name) && (d.isFile() || (d.isSymbolicLink() && isFile(`${dir}/${d.name}`)))) files.add(`${dir}/${d.name}`)
  }
  return [...files].sort()
}

export function snapshot (project) {
  if (!project?.root || !project.oracles?.length) return {}
  const out = {}
  for (const f of expand(project.oracles, project.root)) {
    const key = f.startsWith(norm(project.root) + '/') ? f.slice(norm(project.root).length + 1) : f
    out[key] = hash(f)
  }
  return out
}

// Display-only twin of snapshot() for the board server's background refresh: async reads, bounded concurrency; a failed read rejects so the caller keeps its last good answer. The
// judges (issue done, audit, oracle-lock) keep using the synchronous snapshot() so they always hash fresh.
export async function snapshotAsync (project, { limit = 6 } = {}) {
  if (!project?.root || !project.oracles?.length) return {}
  const root = norm(project.root)
  const files = expand(project.oracles, project.root)
  const hashes = await mapLimit(files, limit, async f => createHash('sha256').update(await readFile(f)).digest('hex').slice(0, 16))
  const out = {}
  files.forEach((f, i) => { out[f.startsWith(root + '/') ? f.slice(root.length + 1) : f] = hashes[i] })
  return out
}

export const readLock = (file = LOCK_FILE) => { try { return JSON.parse(readFileSync(file, 'utf8')) } catch { return { projects: {} } } }

export function lock (project, by, { file = LOCK_FILE, now = Date.now() } = {}) {
  const all = readLock(file)
  all.projects ??= {}
  const files = snapshot(project)
  all.projects[project.id] = { lockedAt: new Date(now).toISOString(), by, files }
  writeFileSync(file, JSON.stringify(all, null, 2) + '\n')
  return Object.keys(files).length
}

// Strictly additive re-lock: hashes checker files that are not in the lock yet and changes nothing else. It refuses
// (writes nothing) when the project has no lock yet, when any locked checker was changed or deleted (that needs the user's
// OK: `lock` with by=user), or when there is nothing new. The lock's own lockedAt/by stay as they were; each addition is
// recorded under `additive` (who, when, which files) and shown by the audit.
export function lockAdditive (project, by, { file = LOCK_FILE, now = Date.now() } = {}) {
  const all = readLock(file)
  const entry = all.projects?.[project.id]
  if (!entry) return { ok: false, refused: ['no lock exists for this project yet: the user locks it first (oracle-lock --by user)'], added: [] }
  const cur = snapshot(project)
  const refused = []
  for (const [f, h] of Object.entries(entry.files)) {
    if (!(f in cur)) refused.push(`${f} was deleted after the lock`)
    else if (cur[f] !== h) refused.push(`${f} changed after the lock`)
  }
  if (refused.length) return { ok: false, refused: [...refused, 'a change to a locked checker needs the user: oracle-lock --by user'], added: [] }
  const added = Object.keys(cur).filter(f => !(f in entry.files)).sort()
  if (!added.length) return { ok: false, refused: ['no new checker files to lock'], added: [] }
  for (const f of added) entry.files[f] = cur[f]
  entry.additive = [...(entry.additive ?? []), { at: new Date(now).toISOString(), by, files: added }]
  writeFileSync(file, JSON.stringify(all, null, 2) + '\n')
  return { ok: true, refused: [], added }
}

// Audit findings for one game (same shape as lib/audit.mjs). A checkout that is not on its default branch is not
// compared: the lock hashes the default branch, so a feature branch would raise false oracle-changed alerts.
export function oracleFindings (project, { file = LOCK_FILE, now = Date.now() } = {}) {
  if (!project?.oracles?.length || !project.root) return []
  const entry = readLock(file).projects?.[project.id]
  if (!entry) return unlocked(project)
  const off = offDefaultFinding(checkoutBranch(project.root))
  if (off) return [off]
  return compareLock(project, entry, snapshot(project), now)
}

export async function oracleFindingsAsync (project, { file = LOCK_FILE, now = Date.now() } = {}) {
  if (!project?.oracles?.length || !project.root) return []
  const entry = readLock(file).projects?.[project.id]
  if (!entry) return unlocked(project)
  const off = offDefaultFinding(await checkoutBranchAsync(project.root))
  if (off) return [off]
  return compareLock(project, entry, await snapshotAsync(project), now)
}

const unlocked = project => [{ level: 'check', code: 'oracle-unlocked', id: null, text: `the checkers (${project.oracles.length} patterns) are not locked yet - ask the user to run the lock`, suggest: 'npm run issue -- oracle-lock --by user   (the user only)' }]

function compareLock (project, entry, cur, now) {
  const out = []
  for (const [f, h] of Object.entries(entry.files)) {
    if (!(f in cur)) out.push({ level: 'fix', code: 'oracle-deleted', id: null, text: `checker ${f} was deleted after the lock - restore it or get the user's OK`, suggest: null })
    else if (cur[f] !== h) out.push({ level: 'fix', code: 'oracle-changed', id: null, text: `checker ${f} changed after the lock (${entry.lockedAt.slice(0, 16)}) - a change to what judges the work needs the user's OK; revert it or ask`, suggest: `git diff -- "${f}"` })
  }
  for (const f of Object.keys(cur)) {
    if (!(f in entry.files)) out.push({ level: 'info', code: 'oracle-new', id: null, text: `new checker ${f} is not in the lock yet (the user locks it)`, suggest: null })
  }
  for (const a of entry.additive ?? []) {
    if (a.at && now - Date.parse(a.at) < RECENT_MS) out.push({ level: 'info', code: 'oracle-additive', id: null, text: `${a.by} locked ${a.files.length} new checker file(s) additively at ${String(a.at).slice(0, 16)}: ${a.files.join(', ')}`, suggest: null })
  }
  const at = Date.parse(entry.lockedAt)
  if (at && now - at < RECENT_MS && entry.by && !/^user\b/i.test(entry.by)) {
    out.push({ level: 'check', code: 'oracle-relocked', id: null, text: `the checker lock was renewed by ${entry.by} (not the user) at ${entry.lockedAt.slice(0, 16)}`, suggest: null })
  }
  return out
}
