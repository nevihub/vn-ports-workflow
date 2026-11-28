// Claim leases: a claim is a lease that lapses when its holder goes quiet. The last sign of life is the newest of the
// claim time, the last `progress` line (ProgressAt), the last `beat` (AliveAt) and the last dated note on the ticket.
// (Commits are not read: they would need a git call per ticket on every board refresh.) After the lease period
// (default 6 h, `leaseHours` per project in projects.json) the claim shows as stale, `issue audit` lists it, and an
// explicit `issue start <ID>` by another agent may take it over; nothing ever rewrites a claim by itself.
import { lastNoteAt } from './ledger.mjs'

export const DEFAULT_LEASE_HOURS = 6

export function leaseHours (project) {
  const h = Number(project?.leaseHours)
  return Number.isFinite(h) && h > 0 ? h : DEFAULT_LEASE_HOURS
}

const ms = v => { const t = Date.parse(v ?? ''); return Number.isFinite(t) ? t : 0 }

// Epoch ms of the newest sign of life of a claimed item, or null when none is dated.
export function lastSignOfLife (it) {
  const claimed = it.date ? Date.parse(`${it.date}T${it.time ?? '00:00'}:00`) : 0
  const last = Math.max(Number.isFinite(claimed) ? claimed : 0, ms(it.progressAt), ms(it.aliveAt), lastNoteAt(it.notes) ?? 0)
  return last || null
}

// { quietHours, since } when the claim has been quiet longer than the lease, else null.
export function staleClaim (it, { now = Date.now(), hours = DEFAULT_LEASE_HOURS } = {}) {
  if (it?.state !== 'claimed') return null
  const last = lastSignOfLife(it)
  if (!last || now - last <= hours * 3600_000) return null
  return { quietHours: Math.floor((now - last) / 3600_000), last }
}
