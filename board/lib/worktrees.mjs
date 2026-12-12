// Other checkouts (git worktrees) of a project and its recent commit times - read-only, cached 15 s. Worktrees often
// live outside VN-Ports (~/.codex/worktrees, ~/.local/share/opencode/worktree), so everything goes through git.
import { execFile, execFileSync } from 'node:child_process'
import { realpathSync, statSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { promisify } from 'node:util'
import { mapLimit } from './async-pool.mjs'
import { evictParsedLedger, parsedLedger } from './ledger-cache.mjs'

const norm = p => p.replace(/\\/g, '/').replace(/\/+$/, '').toLowerCase()
const quiet = { windowsHide: true, stdio: ['ignore', 'pipe', 'ignore'] }
const ledgerStamp = dir => { try { const s = statSync(join(dir, 'docs', 'BACKLOG.md')); return `${s.mtimeMs}:${s.size}` } catch { return 'none' } }
// Merged: the worktree's HEAD is already in this checkout and its ledger has no uncommitted edit, so every ledger
// line it holds is in (or was superseded by) this ledger. Its old claims and blocks must not hide tickets here.
// Two git calls per worktree (Sakura has 50+) froze the board for seconds, so the answer is reused until the
// main HEAD, the worktree HEAD or its ledger file changes.
const mergedCache = new Map()
const mergedHit = (rootHead, dir, head) => {
  const key = `${rootHead}|${head}|${ledgerStamp(dir)}`
  const hit = mergedCache.get(dir)
  return { key, hit: rootHead && hit?.key === key ? hit : null }
}
const isMerged = (root, rootHead, dir, head) => {
  if (!head) return false
  const { key, hit } = mergedHit(rootHead, dir, head)
  if (hit) return hit.merged
  let merged = false
  try {
    execFileSync('git', ['merge-base', '--is-ancestor', head, 'HEAD'], { cwd: root, ...quiet })
    merged = !execFileSync('git', ['status', '--porcelain', '--', 'docs/BACKLOG.md'], { cwd: dir, encoding: 'utf8', ...quiet }).trim()
  } catch {}
  mergedCache.set(dir, { key, merged })
  return merged
}
// Same answer as isMerged, but through async git so the board server's background refresh never blocks its event loop.
const MERGED_CONCURRENCY = 4
const isMergedAsync = async (root, rootHead, dir, head) => {
  if (!head) return false
  const { key, hit } = mergedHit(rootHead, dir, head)
  if (hit) return hit.merged
  let merged = false
  try {
    await gitAsync('git', ['merge-base', '--is-ancestor', head, 'HEAD'], { cwd: root, windowsHide: true })
    merged = !(await gitAsync('git', ['status', '--porcelain', '--', 'docs/BACKLOG.md'], { cwd: dir, encoding: 'utf8', windowsHide: true })).stdout.trim()
  } catch {}
  mergedCache.set(dir, { key, merged })
  return merged
}
const cache = new Map()
const ledgerPaths = new Map()

const refreshSources = sources => sources.map(source => {
  const ledger = parsedLedger(source.ledgerPath)
  return { ...source, md: ledger.md, items: ledger.items }
})

const updateLedgerIndex = (rootKey, sources) => {
  const next = new Set(sources.map(s => resolve(s.ledgerPath)))
  for (const old of ledgerPaths.get(rootKey) ?? []) if (!next.has(old)) evictParsedLedger(old)
  ledgerPaths.set(rootKey, next)
}

const LIST_ARGS = ['worktree', 'list', '--porcelain']
const LOG_ARGS = ['log', '-n', '400', '--format=%h\t%cI']
const gitSync = (root, args) => { try { return execFileSync('git', args, { cwd: root, encoding: 'utf8', ...quiet }) } catch { return '' } }
const gitAsync = promisify(execFile)

export function worktrees (root, { maxAgeMs = 15000, now = Date.now() } = {}) {
  const hit = cache.get(norm(resolve(root)))
  if (hit && now - hit.at < maxAgeMs) return { ...hit, sources: refreshSources(hit.sources) }
  return build(root, gitSync(root, LIST_ARGS), gitSync(root, LOG_ARGS), now)
}

// The board server calls this in the background so a page request never waits on git (the server is single-threaded).
export async function refreshWorktrees (root) {
  const run = args => gitAsync('git', args, { cwd: root, windowsHide: true, maxBuffer: 16 << 20 }).then(r => r.stdout, () => '')
  const [porcelain, log] = await Promise.all([run(LIST_ARGS), run(LOG_ARGS)])
  const { rootHead, entries } = parseBlocks(root, porcelain)
  const flags = await mapLimit(entries, MERGED_CONCURRENCY, e => isMergedAsync(root, rootHead, e.dir, e.head))
  build(root, porcelain, log, Date.now(), new Map(entries.map((e, i) => [e.dir, flags[i]])))
}

function parseBlocks (root, porcelain) {
  // On macOS Git returns /private/var even when the caller opened /var.
  try { root = realpathSync.native(root) } catch {}
  const blocks = porcelain.split(/\r?\n\r?\n/)
  const rootHead = blocks.find(b => norm(b.match(/^worktree (.+)$/m)?.[1]?.trim() ?? '') === norm(root))?.match(/^HEAD ([0-9a-f]+)$/m)?.[1] ?? null
  const entries = []
  for (const block of blocks) {
    const dir = block.match(/^worktree (.+)$/m)?.[1]?.trim()
    if (!dir || norm(dir) === norm(root)) continue
    if (/^prunable /m.test(block)) continue
    entries.push({ block, dir, head: block.match(/^HEAD ([0-9a-f]+)$/m)?.[1] ?? null })
  }
  return { rootHead, entries }
}

// `mergedMap` (dir -> bool) carries answers computed asynchronously; without it each worktree is checked synchronously.
function build (root, porcelain, log, now, mergedMap = null) {
  const rootKey = norm(resolve(root))
  const commits = new Map()
  for (const line of log.split('\n')) {
    const [h, iso] = line.trim().split('\t')
    if (h && iso) commits.set(h, Date.parse(iso))
  }
  const { rootHead, entries } = parseBlocks(root, porcelain)
  const sources = []
  for (const { block, dir, head } of entries) {
    const branch = block.match(/^branch (.+)$/m)?.[1]?.trim().replace(/^refs\/heads\//, '') ?? null
    // A worktree named like the main folder (~/.codex/worktrees/e8-hub-hover/Subahibi) is called by its parent.
    const parts = dir.split('/').filter(Boolean)
    const name = parts.length > 1 && norm(parts.at(-1)) === norm(root).split('/').pop() ? parts.at(-2) : parts.at(-1)
    const ledgerPath = join(dir, 'docs', 'BACKLOG.md')
    sources.push({ name, dir, branch, head, merged: mergedMap?.has(dir) ? mergedMap.get(dir) : isMerged(root, rootHead, dir, head), ledgerPath, md: null, items: null })
  }
  updateLedgerIndex(rootKey, sources)
  const res = { at: now, porcelain, sources: refreshSources(sources), commits }
  cache.set(rootKey, res)
  return res
}
