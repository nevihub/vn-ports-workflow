import { test } from 'node:test'
import assert from 'node:assert/strict'
import { parse } from '../lib/ledger.mjs'
import { userAsks, waitStates } from '../lib/project-state.mjs'

const ledger = parse([
  '### [E38] Image format',
  'Status: CLAIMED by claude, 2026-11-08 00:22',
  'Progress: 60% - encoding the whole game in the background',
  '### [E39] Trim sheets',
  'Status: CLAIMED by claude, 2026-11-08 00:22',
  'Needs: E38',
  '### [E41] Phone copies',
  'Status: CLAIMED by claude, 2026-11-08 00:22',
  'Progress: 0% - waiting on E39 to finish the engine seam',
  '### [E36] White page',
  'Status: CLAIMED by pi, 2026-11-08 11:59',
  "Progress: 70% - diagnostic log works; waits for the user's next iPhone run",
  '### [E40] Done dep',
  'Status: CLAIMED by claude, 2026-11-08 00:22',
  'Needs: E1',
  '### [E1] Old',
  'Status: DONE 2026-11-01 - ok',
].join('\n'))

test('waitStates: unmet Needs and "waiting on" progress mark a claimed card waiting; background work is still working', () => {
  const w = waitStates(ledger)
  assert.equal(w.has('E38'), false, 'a background job is work, not waiting')
  assert.deepEqual(w.get('E39'), { on: 'E38', user: false })
  assert.deepEqual(w.get('E41'), { on: 'E39 to finish the engine seam', user: false })
  assert.equal(w.has('E40'), false, 'a done Needs ticket does not hold the card')
})

test('waitStates and userAsks: a claimed card that waits for the user needs the user', () => {
  assert.deepEqual(waitStates(ledger).get('E36'), { on: 'you', user: true })
  assert.deepEqual(userAsks(ledger).now.map(a => a.id), ['E36'])
})
