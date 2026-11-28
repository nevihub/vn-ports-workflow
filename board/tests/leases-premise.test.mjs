import { test } from 'node:test'
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { audit } from '../lib/audit.mjs'
import { DEFAULT_LEASE_HOURS, lastSignOfLife, leaseHours, staleClaim } from '../lib/lease.mjs'
import { parse } from '../lib/ledger.mjs'
import { formatPremise, needsPremise, parsePremise, premiseNotice, premiseRefusal } from '../lib/premise.mjs'

const ISSUE = join(dirname(fileURLToPath(import.meta.url)), '..', 'issue.mjs')
const ledgerOf = lines => `### Lane E\n\n${lines.join('\n')}\n`
const make = text => {
  const root = mkdtempSync(join(tmpdir(), 'lease-'))
  mkdirSync(join(root, 'docs'))
  writeFileSync(join(root, 'docs', 'BACKLOG.md'), text)
  const run = (...a) => spawnSync(process.execPath, [ISSUE, '--root', root, ...a], { encoding: 'utf8', cwd: root })
  const read = () => readFileSync(join(root, 'docs', 'BACKLOG.md'), 'utf8')
  return { root, run, read, items: () => parse(read()) }
}
const hoursAgo = h => new Date(Date.now() - h * 3600_000)
const stamp = d => `${new Intl.DateTimeFormat('sv-SE', { dateStyle: 'short', timeStyle: 'short' }).format(d)}`

test('lease: default 6 h, per-project override, newest sign of life wins', () => {
  assert.equal(DEFAULT_LEASE_HOURS, 6)
  assert.equal(leaseHours({}), 6)
  assert.equal(leaseHours({ leaseHours: 2 }), 2)
  assert.equal(leaseHours({ leaseHours: 'x' }), 6)
  const now = Date.parse('2026-11-23T12:00:00')
  const it = { state: 'claimed', date: '2026-11-23', time: '03:00', notes: [], progressAt: null, aliveAt: null }
  assert.equal(staleClaim(it, { now, hours: 6 }).quietHours, 9)
  assert.equal(staleClaim(it, { now, hours: 10 }), null, 'a longer lease keeps it alive')
  const beat = { ...it, aliveAt: new Date(Date.parse('2026-11-23T10:00:00')).toISOString() }
  assert.equal(staleClaim(beat, { now, hours: 6 }), null, 'a beat renews the lease')
  assert.equal(lastSignOfLife(beat), Date.parse(beat.aliveAt))
  const noted = { ...it, notes: ['2026-11-23 11:30 someone: hello'] }
  assert.equal(staleClaim(noted, { now, hours: 6 }), null, 'a dated note counts')
  assert.equal(staleClaim({ ...it, state: 'open' }, { now }), null)
})

test('audit: stale claims use the lease passed in and keep the text the maintainer parses', () => {
  const md = ledgerOf(['### [E1] a', `Status: CLAIMED by codex wt-1, ${stamp(hoursAgo(7))}`, '', '### [E2] b', `Status: CLAIMED by codex wt-2, ${stamp(hoursAgo(5))}`])
  const at = f => f.filter(x => x.code === 'stale-claim').map(x => x.id)
  assert.deepEqual(at(audit(parse(md), { md })), ['E1'], 'default lease: 7 h stale, 5 h not')
  assert.deepEqual(at(audit(parse(md), { md, staleHours: 4 })).sort(), ['E1', 'E2'])
  const f = audit(parse(md), { md }).find(x => x.code === 'stale-claim')
  assert.match(f.text, /^E1 claimed by codex wt-1 with no update for \d+ h/)
  assert.match(f.suggest, /issue -- beat E1/)
})

test('beat renews, start takes over a stale claim with a note, and a fresh claim is refused', () => {
  const { run, read } = make(ledgerOf(['### [E1] old', `Status: CLAIMED by codex wt-old, ${stamp(hoursAgo(9))}`, 'Progress: 40% - tracing', `ProgressAt: ${hoursAgo(9).toISOString()}`, 'Model: m1', '',
    '### [E2] fresh', `Status: CLAIMED by codex wt-new, ${stamp(hoursAgo(1))}`]))
  assert.notEqual(run('claim', 'E2', '--by', 'claude b').status, 0, 'a live claim stays protected')
  assert.match(run('claim', 'E2', '--by', 'claude b').stderr, /already CLAIMED/)
  const bare = run('start', '--by', 'claude b', '--model', 'm')
  assert.doesNotMatch(read(), /CLAIMED by claude b/, 'a bare start never takes a stale claim by itself')
  assert.match(bare.stdout, /stale claims \(lease 6 h/)
  assert.match(bare.stdout, /E1 codex wt-old/)
  const beat = run('beat', 'E1')
  assert.equal(beat.status, 0, beat.stderr)
  assert.match(read(), /AliveAt: /)
  assert.notEqual(run('claim', 'E1', '--by', 'claude b').status, 0, 'a beat renews the lease')
})

test('takeover writes a note naming the old holder and clears its progress', () => {
  const { run, read, items } = make(ledgerOf(['### [E1] old', `Status: CLAIMED by codex wt-old, ${stamp(hoursAgo(9))}`, 'Progress: 40% - tracing', `ProgressAt: ${hoursAgo(9).toISOString()}`, 'Model: m1', '']))
  const r = run('start', 'E1', '--by', 'claude wt-new', '--model', 'm2')
  assert.equal(r.status, 0, r.stderr)
  assert.match(r.stdout, /TAKEOVER E1: held by codex wt-old since .*last sign of life/)
  const e1 = items().find(i => i.id === 'E1')
  assert.equal(e1.owner, 'claude wt-new')
  assert.equal(e1.model, 'm2')
  assert.equal(e1.progress, null)
  assert.ok(e1.notes.some(n => /took over a stale claim from codex wt-old/.test(n) && /tracing/.test(n)), e1.notes.join('|'))
  assert.match(read(), /CLAIMED by claude wt-new/)
})

test('a project lease override changes what is stale', () => {
  const md = ledgerOf(['### [E1] a', `Status: CLAIMED by codex wt-1, ${stamp(hoursAgo(7))}`])
  assert.equal(audit(parse(md), { md, staleHours: 12 }).some(x => x.code === 'stale-claim'), false)
})

test('premise: the rule is a bug whose Plain cites an address', () => {
  assert.equal(needsPremise({ type: 'bug', plain: 'STQK (0x71000438c0) only marks the layer' }), true)
  assert.equal(needsPremise({ type: 'bug', plain: 'the button is blue' }), false)
  assert.equal(needsPremise({ type: 'task', plain: 'see 0x71000438c0' }), false)
  const p = parsePremise(formatPremise({ verdict: 'wrong', by: 'codex x', at: '2026-11-23 10:00', evidence: 'a | b' }))
  assert.deepEqual([p.verdict, p.by, p.evidence], ['wrong', 'codex x', 'a / b'])
  assert.equal(parsePremise('maybe | x'), null)
  assert.match(premiseNotice({ id: 'E9', type: 'bug', plain: 'at 0x71000438c0' }).join('\n'), /NO PREMISE CHECK on E9/)
  assert.deepEqual(premiseNotice({ id: 'E9', type: 'bug', plain: 'at 0x71000438c0', premise: 'holds | a | now | ok' }), [])
  assert.match(premiseRefusal({ id: 'E9', createdBy: 'Claude A' }, 'claude a'), /another agent/)
  assert.equal(premiseRefusal({ id: 'E9', createdBy: 'claude a' }, 'codex b'), null)
})

test('premise command: start warns until a check is recorded; wrong proposes a drop but never drops', () => {
  const { run, read, items } = make(ledgerOf(['### [E1] address bug', 'Plain: Knife differs at 0x71000438c0 (game.rs:12).', 'Status: OPEN', 'Type: bug', 'CreatedBy: claude filer', '',
    '### [E2] plain bug', 'Plain: Something looks off.', 'Status: OPEN', 'Type: bug']))
  const start = run('start', 'E1', '--by', 'codex builder', '--model', 'm')
  assert.match(start.stdout, /NO PREMISE CHECK on E1/)
  const second = run('start', 'E2', '--by', 'codex builder', '--model', 'm')
  assert.match(second.stdout, /E2: CLAIMED/)
  assert.doesNotMatch(second.stdout, /NO PREMISE CHECK/, 'no address in Plain: no check needed')
  assert.doesNotMatch(run('show', 'E2').stdout, /Premise/)
  assert.notEqual(run('premise', 'E1', '--by', 'claude filer', '--verdict', 'holds', '--evidence', 'looked again').status, 0, 'the filer cannot check its own ticket')
  assert.notEqual(run('premise', 'E1', '--by', 'codex x', '--verdict', 'maybe', '--evidence', 'x').status, 0)
  assert.notEqual(run('premise', 'E1', '--by', 'codex x', '--verdict', 'holds').status, 0, 'evidence is required')
  const bad = run('premise', 'E1', '--by', 'codex checker', '--verdict', 'wrong', '--evidence', 'tables are 0x1000 off on 1.0.2; count is 0')
  assert.equal(bad.status, 0, bad.stderr)
  assert.match(bad.stdout, /Nothing was dropped/)
  assert.match(bad.stdout, /npm run issue -- drop E1 --reason "premise wrong: tables are 0x1000 off/)
  const e1 = items().find(i => i.id === 'E1')
  assert.notEqual(e1.state, 'dropped')
  assert.equal(parsePremise(e1.premise).verdict, 'wrong')
  assert.ok(e1.notes.some(n => /premise wrong/.test(n)))
  assert.match(read(), /^Premise: wrong \| codex checker \|/m)
  const audited = run('audit', '--json')
  assert.ok(JSON.parse(audited.stdout).some(f => f.code === 'premise-wrong' && f.id === 'E1'))
})
