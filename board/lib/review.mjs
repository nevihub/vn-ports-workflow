// Code-review helpers: parse a reviewer's findings (knowledge/REVIEW.md format), score them against a known bug
// (council-evals.json), and keep receipts in state/reviews.jsonl for noise and hit-rate stats.
import { appendFileSync, existsSync, mkdirSync, readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

export const REVIEWS_FILE = join(dirname(fileURLToPath(import.meta.url)), '..', 'state', 'reviews.jsonl')
export const EVALS_FILE = join(dirname(fileURLToPath(import.meta.url)), '..', 'council-evals.json')
export const LINE_SLACK = 10 // a finding this many lines from the fixed hunk still counts as found

// Files a code review should read; docs, ledgers and lockfiles are skipped.
const SKIP = [/(^|\/)docs\//i, /\.md$/i, /(^|\/)package-lock\.json$/i, /(^|\/)oracles\.lock\.json$/i, /\.(png|jpe?g|webp|gif|ico|svg)$/i]
export const isCodeFile = path => !SKIP.some(re => re.test(path.replace(/\\/g, '/')))

const LOC = /([A-Za-z0-9_.@\/\\-]+\.[A-Za-z0-9]{1,5}):(\d+)(?:-(\d+))?/

// `F3 [should] [new] src/a.js:12 claim...` -> { n, tags, path, line, lineEnd, text }. Bullets and bold are allowed.
export function parseFindings (text) {
  const out = []
  for (const raw of String(text).split(/\r?\n/)) {
    const line = raw.replace(/\*\*/g, '').replace(/`/g, '')
    const m = /^\s*(?:[-*]\s*)?F(\d+)\b[:.)]?\s*(.*)$/.exec(line)
    if (!m) continue
    const rest = m[2]
    const tags = [...rest.matchAll(/\[([^\]]+)\]/g)].map(t => t[1].trim().toLowerCase())
    const loc = LOC.exec(rest)
    out.push({
      n: Number(m[1]),
      tags,
      path: loc ? loc[1].replace(/\\/g, '/') : null,
      line: loc ? Number(loc[2]) : null,
      lineEnd: loc ? Number(loc[3] ?? loc[2]) : null,
      text: rest.trim()
    })
  }
  return out
}

const samePath = (a, b) => {
  const x = a.toLowerCase().replace(/^\.\//, ''); const y = b.toLowerCase().replace(/^\.\//, '')
  return x === y || x.endsWith('/' + y) || y.endsWith('/' + x)
}

// hit: a finding cites a fixed file within LINE_SLACK lines of the fixed range. near: right file, wrong place.
export function scoreCase (evalCase, findings, { slack = LINE_SLACK } = {}) {
  let best = { result: 'miss', finding: null }
  for (const f of findings) {
    if (!f.path) continue
    for (const file of evalCase.files) {
      if (!samePath(f.path, file.path)) continue
      const [lo, hi] = file.lines
      const overlaps = f.line <= hi + slack && f.lineEnd >= lo - slack
      if (overlaps) return { result: 'hit', finding: f, total: findings.length }
      if (best.result === 'miss') best = { result: 'near', finding: f }
    }
  }
  return { ...best, total: findings.length }
}

// The case list names private game commits, so the public copy has none: no file means no cases.
export function loadEvals (file = EVALS_FILE) {
  if (!existsSync(file)) return []
  return JSON.parse(readFileSync(file, 'utf8')).cases
}

export function logReview (entry, file = REVIEWS_FILE) {
  mkdirSync(dirname(file), { recursive: true })
  appendFileSync(file, JSON.stringify({ at: new Date().toISOString(), ...entry }) + '\n')
}

export function readReviews (file = REVIEWS_FILE) {
  if (!existsSync(file)) return []
  return readFileSync(file, 'utf8').split('\n').filter(Boolean).map(l => JSON.parse(l))
}

const pct = (a, b) => (b ? `${Math.round((100 * a) / b)}%` : '-')

// Noise per review kind (merge/council) and, for evals, hit rate per seat (model).
export function stats (entries) {
  const lines = []
  for (const kind of ['merge', 'council']) {
    const rs = entries.filter(e => e.kind === kind)
    if (!rs.length) continue
    const sum = k => rs.reduce((s, e) => s + (Number(e[k]) || 0), 0)
    const found = sum('found'); const real = sum('real')
    lines.push(`${kind}: ${rs.length} reviews, ${found} findings, ${real} real (${pct(real, found)}), ` +
      `${sum('wrong')} wrong, ${sum('intentional')} intentional, ${sum('minor')} not worth it; ` +
      `${sum('fixed')} fixed before merge, ${rs.filter(e => !Number(e.found)).length} clean`)
    if (kind === 'merge') {
      const rounds = rs.map(e => Number(e.round) || 1)
      lines.push(`  rounds: ${rounds.filter(r => r === 1).length} one-round, ${rounds.filter(r => r > 1).length} needed a second`)
    }
  }
  const evals = entries.filter(e => e.kind === 'eval')
  if (evals.length) {
    const seats = new Map()
    // Latest score per seat+case wins, so a re-score replaces the old one.
    for (const e of evals) seats.set(`${e.seat}\u0000${e.case}`, e)
    const bySeat = new Map()
    for (const e of seats.values()) {
      const s = bySeat.get(e.seat) ?? { cases: 0, hit: 0, near: 0, findings: 0 }
      s.cases++; s.findings += Number(e.total) || 0
      if (e.result === 'hit') s.hit++
      if (e.result === 'near') s.near++
      bySeat.set(e.seat, s)
    }
    lines.push('council eval (known bugs found):')
    for (const [seat, s] of [...bySeat].sort((a, b) => b[1].hit / b[1].cases - a[1].hit / a[1].cases)) {
      lines.push(`  ${seat}: ${s.hit}/${s.cases} found (${pct(s.hit, s.cases)}), ${s.near} right file only, ` +
        `${(s.findings / s.cases).toFixed(1)} findings per case`)
    }
  }
  return lines.length ? lines.join('\n') : 'No reviews logged yet.'
}
