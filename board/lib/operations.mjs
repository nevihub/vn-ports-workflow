import { execFileSync } from 'node:child_process'
import { existsSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { archiveDecisions, archiveNotes } from './backlog.mjs'
import { parse } from './ledger.mjs'
import { leaseHours, staleClaim } from './lease.mjs'
import { currentStateFindings } from './document-size.mjs'

export function documentationFindings (base) {
  const README = read(join(base, 'README.md'))
  const warnings = []
  if (README.includes('`npm run issue -- start`')) warnings.push('start example lacks agent and model')
  if (README.includes('docs/AGENT-START.md') && !existsSync(join(base, 'docs/AGENT-START.md'))) warnings.push('missing onboarding guide')
  const scripts = JSON.parse(read(join(base, 'package.json')) || '{}').scripts ?? {}
  for (const name of ['begin', 'context', 'finish', 'health', 'workspace']) {
    const file = scripts[name]?.match(/^node (\S+)/)?.[1]
    if (!file || !existsSync(join(base, file))) warnings.push('missing command or entrypoint: ' + name)
  }
  return warnings
}

const read = file => existsSync(file) ? readFileSync(file, 'utf8') : ''
export function inventory (root) {
  try {
    const list = execFileSync('git', ['worktree', 'list', '--porcelain'], { cwd: root, windowsHide: true, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'], timeout: 5000 })
    return { registered: (list.match(/^worktree /gm) ?? []).length, prunable: (list.match(/^prunable(?: |$)/gm) ?? []).length }
  } catch { return { error: 'worktree inventory unavailable' } }
}

export function health (project, now = Date.now()) {
  const { root, id } = project
  if (!root || !existsSync(join(root, 'docs/BACKLOG.md'))) return { id, error: 'ledger unavailable' }
  const doc = name => read(join(root, 'docs', name + '.md'))
  const md = doc('BACKLOG')
  const cutoff = new Intl.DateTimeFormat('sv-SE').format(new Date(now - 7 * 86400000))
  const notes = archiveNotes(md, '', cutoff)
  const decisions = archiveDecisions(doc('DECISIONS'), '', cutoff)
  const stale = parse(md).filter(i => staleClaim(i, { now, hours: leaseHours(project) })).map(i => i.id)
  return { id, ...inventory(root), bytes: Buffer.byteLength(md), stale, oversizedHandoffs: currentStateFindings(project).length,
    archive: { notes: notes.moved, decisions: decisions.moved, bytesSaved: Buffer.byteLength(md) - Buffer.byteLength(notes.md) } }
}

export function syncSummary (file, now = Date.now()) {
  if (!existsSync(file)) return null
  try {
    const state = JSON.parse(read(file))
    const held = state.held ?? []
    const ages = held.map(h => Date.parse(h.firstSeen)).filter(Number.isFinite)
    return { held: held.length, code: held.filter(h => h.key?.endsWith('.mjs')).length,
      oldestDays: ages.length ? Math.max(0, Math.floor((now - Math.min(...ages)) / 86400000)) : null,
      blocked: ['blocked', 'error'].includes(state.result) }
  } catch { return { unavailable: true } }
}

// Supply the eligible machines from the live environment reads. Ignore stale snapshots.
export function selectMachine (machines, now = Date.now()) {
  return machines.filter(m => m.eligible && m.cpuCount > 0 && m.workers >= 0 && m.workers < m.cpuCount &&
    Number.isFinite(m.cpuUsedPercent) && m.memoryAvailableGb >= 4 && m.pressure?.cpu && !Object.values(m.pressure).includes('severe') &&
    now >= m.at && now - m.at < 60000).sort((a, b) => a.cpuUsedPercent - b.cpuUsedPercent || b.memoryAvailableGb - a.memoryAvailableGb)[0]?.label
}
