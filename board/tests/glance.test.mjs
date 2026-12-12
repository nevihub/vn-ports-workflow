import assert from 'node:assert/strict'
import { test } from 'node:test'
import { glance } from '../board.mjs'

test('glance: stage track, needs-you, working and closed-today for the All-ports view', () => {
  const d = {
    timeline: { here: 'S1', stages: [{ id: 'S0', title: 'Research', state: 'done', percent: 100 }, { id: 'S1', title: 'Play', state: 'active', percent: 40, playableStage: true }] },
    items: [
      { id: 'U1', lane: 'U', state: 'open', plain: 'check on your phone', prio: 'P3' },
      { id: 'U2', lane: 'U', state: 'done', plain: 'old ask', date: '2026-12-03' },
      { id: 'E1', lane: 'E', state: 'claimed', plain: 'fix saves', model: 'Opus 5.5', percent: 30 },
      { id: 'E2', lane: 'E', state: 'claimed', plain: 'waits for you', waitUser: true },
      { id: 'E3', lane: 'E', state: 'claimed', plain: 'waits on E1', waitOn: 'E1' },
      { id: 'E4', lane: 'E', state: 'done', title: 'menu fix', date: '2026-12-03' },
      { id: 'E5', lane: 'E', state: 'done', plain: 'older', date: '2026-12-01' }
    ]
  }
  const g = glance(d, '2026-12-03')
  assert.deepEqual(g.stages.map(s => [s.id, s.here, s.playable]), [['S0', false, false], ['S1', true, true]])
  assert.deepEqual(g.you.map(y => y.id), ['U1', 'E2'])
  assert.deepEqual(g.working.map(w => [w.id, w.model, w.stale]), [['E1', 'Opus 5.5', false]])
  assert.deepEqual(g.doneToday, [{ id: 'U2', text: 'old ask' }, { id: 'E4', text: 'menu fix' }])
  assert.deepEqual(glance({ items: [] }, '2026-12-03').stages, [])
})
