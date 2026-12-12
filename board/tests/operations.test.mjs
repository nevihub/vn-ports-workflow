import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { health, selectMachine, syncSummary } from '../lib/operations.mjs'

test('health reports old notes, decisions and expired claims without changing files or exposing text', t => {
  const root = mkdtempSync(join(tmpdir(), 'vn-health-'))
  t.after(() => rmSync(root, { recursive: true, force: true }))
  mkdirSync(join(root, 'docs'))
  const md = '### [E1] example\nStatus: DONE 2025-01-01\nNotes:\n- private-note\n\n### [E2] example\nStatus: CLAIMED by worker, 2025-01-01 12:00\n'
  const ledger = join(root, 'docs/BACKLOG.md')
  writeFileSync(ledger, md)
  writeFileSync(join(root, 'docs/DECISIONS.md'), '# Decisions\n## 2025-01-01 note\n')
  const report = health({ root, id: 'sample' }, Date.UTC(2026, 1, 1))
  assert.equal(report.archive.decisions, 1)
  assert.equal(report.archive.notes, 1)
  assert.deepEqual(report.stale, ['E2'])
  assert.equal(readFileSync(ledger, 'utf8'), md)
  const file = join(root, 'state.json')
  writeFileSync(file, JSON.stringify({ result: 'blocked', held: [{ key: 'private-note.mjs', firstSeen: '2026-01-30' }] }))
  const summary = syncSummary(file, Date.UTC(2026, 1, 1))
  assert.deepEqual(summary, { held: 1, code: 1, oldestDays: 2, blocked: true })
  assert.doesNotMatch(JSON.stringify([report, summary]), /private-note/)
})

test('selection skips stale, overloaded or unsuitable workers', () => {
  const sample = { label: 'ok', eligible: true, at: 100000, workers: 2, cpuCount: 4, cpuUsedPercent: 25, memoryAvailableGb: 8, pressure: { cpu: 'none' } }
  const bad = [{ at: 0 }, { workers: 4 }, { pressure: { cpu: 'severe' } }, { eligible: false }, { memoryAvailableGb: 3 }]
    .map(m => ({ ...sample, label: 'skip', cpuUsedPercent: 0, ...m }))
  assert.equal(selectMachine(bad, sample.at), undefined)
  assert.equal(selectMachine([...bad, sample], sample.at), 'ok')
})
