import { test } from 'node:test'
import assert from 'node:assert/strict'
import { closeSync, mkdtempSync, openSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { acquireInQueue, describe, enqueue, leave, list, park, queueDirFor, refresh } from '../lib/lock-queue.mjs'

const fresh = () => mkdtempSync(join(tmpdir(), 'lockq-'))
const T0 = 1_000_000_000_000
const everyone = () => true
const ids = (dir, opts) => list(dir, { alive: everyone, ...opts }).map(e => e.label)

test('queue dir sits next to the lock file', () => {
  assert.equal(queueDirFor('/x/locks/timing.lock'), '/x/locks/timing.queue')
})

test('FIFO inside a class; quick waiters go before long ones whatever the arrival order', () => {
  const dir = fresh()
  enqueue(dir, { key: 'a', label: 'long-1', priority: 'long', pid: 1, now: T0 })
  enqueue(dir, { key: 'b', label: 'quick-1', priority: 'quick', pid: 2, now: T0 + 10 })
  enqueue(dir, { key: 'c', label: 'long-2', priority: 'long', pid: 3, now: T0 + 20 })
  enqueue(dir, { key: 'd', label: 'quick-2', priority: 'quick', pid: 4, now: T0 + 30 })
  assert.deepEqual(ids(dir, { now: T0 + 40 }), ['quick-1', 'quick-2', 'long-1', 'long-2'])
  assert.throws(() => enqueue(dir, { key: 'x', priority: 'urgent' }), /priority/)
})

test('dead pids are pruned, so a dead head never blocks the next waiter', () => {
  const dir = fresh()
  const dead = new Set([10])
  const alive = pid => !dead.has(pid)
  enqueue(dir, { key: 'a', label: 'first', pid: 10, now: T0, alive })
  enqueue(dir, { key: 'b', label: 'second', pid: 11, now: T0 + 5, alive })
  assert.deepEqual(list(dir, { now: T0 + 6, alive, prune: false }).map(e => e.label), ['second'])
  assert.equal(readdirSync(dir).length, 2, 'prune:false leaves the dead file')
  assert.deepEqual(list(dir, { now: T0 + 6, alive }).map(e => e.label), ['second'])
  assert.equal(readdirSync(dir).length, 1, 'the dead entry was removed')
})

test('a recycled pid cannot keep a dead waiter at the head: its seenAt goes stale', () => {
  const dir = fresh()
  enqueue(dir, { key: 'a', label: 'ghost', pid: 99, now: T0 })
  enqueue(dir, { key: 'b', label: 'real', pid: 100, now: T0 + 1 })
  // pid 99 now belongs to some other process (alive), but nobody refreshed the ghost for 3 minutes
  const later = T0 + 180_000
  const real = readdirSync(dir).map(n => JSON.parse(readFileSync(join(dir, n), 'utf8'))).find(e => e.label === 'real')
  refresh(dir, real, { now: later - 1000 })
  assert.deepEqual(ids(dir, { now: later }), ['real'])
})

test('a parked entry keeps its place for the grace window; a retry under the same key reclaims it', () => {
  const dir = fresh()
  const a = enqueue(dir, { key: 'check:e77|wt', label: 'e77', priority: 'long', pid: 1, now: T0 })
  enqueue(dir, { key: 'other', label: 'later-long', priority: 'long', pid: 2, now: T0 + 1000 })
  park(dir, a, { now: T0 + 2000, graceMs: 150_000 })
  // pid 1 has exited (exit 75), but the entry is still first
  const dead1 = pid => pid !== 1
  assert.deepEqual(ids(dir, { now: T0 + 40_000, alive: dead1 }), ['e77', 'later-long'])
  const again = enqueue(dir, { key: 'check:e77|wt', label: 'e77', priority: 'long', pid: 3, now: T0 + 40_000, alive: dead1 })
  assert.equal(again.reclaimed, true)
  assert.equal(again.enqueuedAt, T0, 'the retry keeps the original place')
  assert.deepEqual(ids(dir, { now: T0 + 40_001, alive: dead1 }), ['e77', 'later-long'])
  // a parked entry nobody comes back for expires
  park(dir, again, { now: T0 + 50_000, graceMs: 150_000 })
  assert.deepEqual(ids(dir, { now: T0 + 50_000 + 150_001, alive: dead1 }), [])
})

// A lock the tests hold with a plain wx file, like timing-lock.mjs does.
function fileLock (file, aliveFn = everyone) {
  return () => {
    for (let i = 0; i < 2; i++) {
      try {
        const fd = openSync(file, 'wx'); closeSync(fd)
        writeFileSync(file, JSON.stringify({ pid: process.pid }) + '\n')
        return { ok: true, release: () => rmSync(file, { force: true }) }
      } catch (e) {
        if (e.code !== 'EEXIST') throw e
        let held = null
        try { held = JSON.parse(readFileSync(file, 'utf8')) } catch {}
        if (held && aliveFn(held.pid)) return { ok: false, holder: held }
        rmSync(file, { force: true })
      }
    }
    return { ok: false, holder: {} }
  }
}

test('waiters take the lock one at a time, quick before long, first come first served', async () => {
  const dir = fresh()
  const file = join(fresh(), 'timing.lock')
  const grab = fileLock(file)
  writeFileSync(file, JSON.stringify({ pid: process.pid }) + '\n') // someone holds it
  const got = []
  const waiter = (label, priority, pid, delay) => new Promise(done => setTimeout(async () => {
    const r = await acquireInQueue({ dir, tryAcquire: grab, key: label, label, priority, pid, waitMs: 20_000, pollMs: 10, alive: everyone })
    got.push(label)
    await new Promise(r2 => setTimeout(r2, 30))
    r.release()
    done()
  }, delay))
  const all = [waiter('long-a', 'long', 1, 0), waiter('quick-a', 'quick', 2, 40), waiter('quick-b', 'quick', 3, 80), waiter('long-b', 'long', 4, 120)]
  await new Promise(r => setTimeout(r, 300))
  assert.deepEqual(got, [], 'nobody jumps a lock that is held')
  rmSync(file, { force: true })
  await Promise.all(all)
  assert.deepEqual(got, ['quick-a', 'quick-b', 'long-a', 'long-b'])
  assert.deepEqual(readdirSync(dir), [], 'every waiter left the queue')
})

test('no deadlock when the holder dies: the head waiter clears the dead lock and runs', async () => {
  const dir = fresh()
  const file = join(fresh(), 'timing.lock')
  writeFileSync(file, JSON.stringify({ pid: 4242 }) + '\n')
  const alive = pid => pid !== 4242
  const r = await acquireInQueue({ dir, tryAcquire: fileLock(file, alive), key: 'k', label: 'k', pid: 7, waitMs: 1000, pollMs: 10, alive })
  assert.equal(r.ok, true)
  r.release()
})

test('a dead head waiter does not block the lock either', async () => {
  const dir = fresh()
  const file = join(fresh(), 'timing.lock')
  const alive = pid => pid !== 5
  enqueue(dir, { key: 'ghost', label: 'ghost', pid: 5, now: Date.now() - 1000, alive })
  const r = await acquireInQueue({ dir, tryAcquire: fileLock(file, alive), key: 'me', label: 'me', pid: 6, waitMs: 1000, pollMs: 10, alive })
  assert.equal(r.ok, true, 'the ghost is pruned and I am first')
  r.release()
})

test('with no wait budget a caller parks and gets exit-75-style data: who is ahead and who holds', async () => {
  const dir = fresh()
  const file = join(fresh(), 'timing.lock')
  writeFileSync(file, JSON.stringify({ pid: process.pid, startedAt: 'then' }) + '\n')
  enqueue(dir, { key: 'first', label: 'first-in-line', pid: process.pid, now: Date.now() - 500, alive: everyone })
  const r = await acquireInQueue({ dir, tryAcquire: fileLock(file), key: 'late', label: 'late', pid: process.pid, waitMs: 0, alive: everyone })
  assert.equal(r.ok, false)
  assert.deepEqual(r.ahead.map(e => e.label), ['first-in-line'])
  assert.equal(readdirSync(dir).length, 2, 'the late caller stays parked, holding its place for its retry')
  leave(r.entry)
})

test('describe is read-only and marks dead entries instead of pruning them', () => {
  const dir = fresh()
  const queue = join(dir, 'timing.queue')
  const alive = pid => pid !== 8
  enqueue(queue, { key: 'a', label: 'gone', pid: 8, now: Date.now(), alive: everyone })
  enqueue(queue, { key: 'b', label: 'here', pid: 9, now: Date.now(), alive: everyone })
  writeFileSync(join(dir, 'timing.lock'), JSON.stringify({ pid: 8, startedAt: 'then' }) + '\n')
  const before = readdirSync(queue).sort()
  const d = describe({ dir, alive })
  assert.deepEqual(d.queue.map(e => e.label), ['here'])
  assert.deepEqual(d.dead.map(e => e.label), ['gone'])
  assert.equal(d.holder.alive, false)
  assert.deepEqual(readdirSync(queue).sort(), before, 'nothing was pruned')
  assert.equal(describe({ dir: join(dir, 'missing') }).holder, null)
})
