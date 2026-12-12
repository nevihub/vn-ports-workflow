import { test } from 'node:test'
import assert from 'node:assert/strict'
import { shutdownAllowed } from '../board.mjs'

const TOKEN = 'a'.repeat(48)
const req = (headers, method = 'POST') => ({ method, headers })

test('only a POST with the per-process token stops the server', () => {
  assert.equal(shutdownAllowed(req({ 'x-board-token': TOKEN }), TOKEN), true)
  assert.equal(shutdownAllowed(req({ 'x-board-token': TOKEN }, 'GET'), TOKEN), false, 'GET is refused')
  assert.equal(shutdownAllowed(req({ 'x-board': 'yes' }), TOKEN), false, 'the old bare header alone is refused')
  assert.equal(shutdownAllowed(req({ 'x-board-token': 'wrong' }), TOKEN), false)
  assert.equal(shutdownAllowed(req({}), TOKEN), false)
})

test('a request through the tunnel or a proxy is refused even with the token', () => {
  for (const h of ['cf-connecting-ip', 'x-forwarded-for', 'forwarded', 'x-real-ip']) {
    assert.equal(shutdownAllowed(req({ 'x-board-token': TOKEN, [h]: '1.2.3.4' }), TOKEN), false, h)
  }
})

test('no server token means nothing can stop it', () => {
  assert.equal(shutdownAllowed(req({ 'x-board-token': '' }), ''), false)
})
