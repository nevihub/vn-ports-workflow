import { join } from 'node:path'
import { audit } from './audit.mjs'
import { rankNext, suggestCombos, suggestOrder } from './backlog.mjs'
import { currentStateFindings } from './document-size.mjs'
import { elsewhereClaims, timeline } from './ledger.mjs'
import { parsedLedger } from './ledger-cache.mjs'
import { dirtyCheckout, gitStatus } from './maintainer.mjs'
import { recoveryCards, recoveryFindings } from './recovery.mjs'
import { leaseHours } from './lease.mjs'
import { oracleFindings } from './oracles.mjs'
import { worktrees } from './worktrees.mjs'

const levelRank = { fix: 0, check: 1, info: 2 }

export function loadProjectState (project, { root = project?.root, now = Date.now(), fresh = false, boardStatusCache = false } = {}) {
  const ledgerPath = root ? join(root, 'docs', 'BACKLOG.md') : null
  const ledger = ledgerPath ? parsedLedger(ledgerPath) : { md: null, items: [] }
  const hasLedger = ledger.md !== null
  const items = ledger.items ?? []
  const wt = root && hasLedger ? worktrees(root, { maxAgeMs: fresh ? 0 : 15000, now }) : { at: now, porcelain: '', sources: [], commits: new Map() }
  const { claims, ghosts } = elsewhereClaims(items, wt.sources)
  const statusRaw = root && hasLedger ? gitStatus(root, { maxAgeMs: boardStatusCache ? 15000 : 0, now }).raw : ''
  const dirty = dirtyCheckout(root, { maxAgeMs: boardStatusCache ? 15000 : 0, now, statusRaw })
  const effective = items.map(it => claims.has(it.id) ? { ...it, ...claims.get(it.id) } : it)
  return { project, root, ledgerPath, hasLedger, md: ledger.md ?? '', items, claims, ghosts, effective, worktrees: wt,
    statusRaw, dirty, now }
}

export function projectGoal (state, { laneOrder = Object.keys(state.project?.lanes ?? {}) } = {}) {
  const { ready } = rankNext(state.items, { laneOrder, elsewhere: state.claims })
  const tl = timeline(state.effective)
  const here = tl.stages.find(s => s.id === tl.here) ?? null
  const unmerged = [...state.claims].filter(([, c]) => c.state === 'done').map(([id]) => id)
  const combos = suggestCombos(ready)
  const order = suggestOrder(state.items, { laneOrder, elsewhere: state.claims })
  return { timeline: tl, here, ready, unmerged, combos, order, effective: state.effective,
    playable: tl.playable, overall: tl.overall }
}

// A non-U card can still wait on the user (a re-lock, an approval, a used-up model quota). Those hide in Unblock/Eta/
// Status text, so a goal loop never saw them and kept re-checking blocked cards instead of asking.
const ASKS_USER = /\b(user|owner)[- ]only\b|--by user|\boracle-lock\b|\bquota\b|usage limits?\b|\b(user|owner) (approval|approves|reviews|decides|re-?locks?|runs|must)\b|^(the )?(user|owner)\b|\bwait(s|ing)? (on|for) (the )?(user|owner|you)\b/i
// A claimed card is waiting, not working, when a Needs ticket is not done yet or its progress says "waiting on/for X".
const WAITS_ON = /\bwait(?:s|ing)?\s+(?:on|for)\s+([^.;:]+)/i

// Per claimed card: { on: what it waits for, user: true when that is the user }. Used by the board's columns.
export function waitStates (items) {
  const byId = new Map(items.map(i => [i.id, i]))
  const out = new Map()
  for (const i of items) {
    if (i.state !== 'claimed') continue
    const text = i.doing ?? i.progress ?? ''
    const user = [i.unblock, i.eta, i.doing, i.progress].some(t => t && ASKS_USER.test(t))
    const pending = (i.needs ?? []).filter(n => byId.get(n) && !['done', 'dropped'].includes(byId.get(n).state))
    const said = text.match(WAITS_ON)?.[1]?.trim()
    if (user) out.set(i.id, { on: 'you', user: true })
    else if (pending.length) out.set(i.id, { on: pending.join(', '), user: false })
    else if (said) out.set(i.id, { on: said.length > 60 ? `${said.slice(0, 57)}...` : said, user: false })
  }
  return out
}

export function userAsks (items) {
  const open = i => i.state !== 'done' && i.state !== 'dropped'
  const byId = new Map(items.map(i => [i.id, i]))
  const pending = i => i.needs.filter(n => byId.get(n) && byId.get(n).state !== 'done')
  const now = []; const later = []
  for (const i of items.filter(open)) {
    if (i.lane === 'U') {
      const wait = pending(i)
      ;(wait.length ? later : now).push({ id: i.id, ask: i.plain ?? i.title, after: wait })
      continue
    }
    const why = [i.unblock, i.eta, i.reason, i.state === 'claimed' ? i.doing : null].find(t => t && ASKS_USER.test(t))
    if (why) now.push({ id: i.id, ask: why })
  }
  return { now, later }
}

export function formatGoal (goal, { handoff = 'HANDOFF.md' } = {}) {
  const lines = []
  const tl = goal.timeline
  if (!tl.stages.length) return `no ## Timeline in docs/BACKLOG.md - the goal is whatever ${handoff} says is next`
  lines.push(`Playable: ${tl.playable ? (tl.playable.yes ? 'yes' : `not yet (needs ${tl.playable.missing.map(m => m.id).join(', ') || '?'})`) : 'unknown'}`)
  lines.push(`Overall: ${tl.overall}% (same as the board${goal.unmerged.length ? `; includes ${goal.unmerged.join(', ')} finished in worktrees not merged yet` : ''})`)
  if (!goal.here) { lines.push('Every stage is done.'); return lines.join('\n') }
  const here = goal.here
  lines.push(`You are here: [${here.id}] ${here.title} - ${here.percent}%`)
  if (here.plain) lines.push(`  ${here.plain}`)
  for (const t of here.tickets) lines.push(`  ${t.id.padEnd(5)} ${t.state.padEnd(8)} ${t.plain ?? t.title ?? ''}`)
  const asks = userAsks(goal.effective)
  const cut = t => (t.length > 160 ? `${t.slice(0, 157)}...` : t)
  if (asks.now.length) {
    lines.push('Waiting on the user:')
    for (const a of asks.now) lines.push(`  ${a.id.padEnd(5)} ${cut(a.ask)}`)
  }
  if (asks.later.length) lines.push(`User checks for later (not ready yet): ${asks.later.map(a => `${a.id} after ${a.after.join(',')}`).join(' · ')}`)
  lines.push(`Ready to start: ${goal.ready.length ? goal.ready.map(i => i.id).join(', ') : 'nothing'}`)
  if (!goal.ready.length) {
    lines.push('-> No agent work can start. End the goal/loop now and tell the user, in plain words, each "Waiting on the user" line above.')
  }
  if (goal.combos.combos.length) {
    lines.push('Run together (one writer per folder; * = give it its own worktree + branch):')
    for (const c of goal.combos.combos) lines.push(`  ${c.size} agents: ${c.ids.map(id => (c.needsWorktree.includes(id) ? `${id}*` : id)).join(' + ')}`)
  }
  if (goal.combos.moreByLane.length) lines.push(`Also ready, same folder as a pick above (one each, own checkout): ${goal.combos.moreByLane.map(g => `${g.ids.join(' ')} (${g.lane})`).join(' · ')}`)
  if (goal.order.length) {
    lines.push('Best order to run (top to bottom; one writer per folder):')
    const waits = new Set(asks.now.map(a => a.id))
    goal.order.forEach((s, i) => lines.push(`  ${i + 1}. ${s.action} ${s.id} - ${s.why}${waits.has(s.id) ? ' (waiting on the user)' : ''}`))
  }
  return lines.join('\n')
}

export function completeAudit (state, { project = state.project, messages = [], lessons = [], now = state.now ?? Date.now(), includeOracles = true, oracleFile, oracleFindingsOverride } = {}) {
  const plans = recoveryCards(state.effective, { messages, lessons, now })
  const findings = [
    ...(includeOracles ? (oracleFindingsOverride ?? oracleFindings(project, { now, file: oracleFile })) : []),
    ...audit(state.items, { md: state.md, elsewhere: state.claims, ghosts: state.ghosts, now, staleHours: leaseHours(project) }),
    ...currentStateFindings(project, { root: state.root }),
    ...recoveryFindings(plans),
  ].sort((a, b) => (levelRank[a.level] ?? 99) - (levelRank[b.level] ?? 99))
  return { findings, plans }
}
