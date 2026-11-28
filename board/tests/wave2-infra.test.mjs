import { test } from 'node:test'
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { mkdtempSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { parse } from '../lib/backlog.mjs'
import { audit } from '../lib/audit.mjs'
import { expand } from '../lib/oracles.mjs'
import { acquireInQueue, renameRetry } from '../lib/lock-queue.mjs'
import { cursor, setCursor } from '../lib/channel.mjs'

const ISSUE = join(dirname(fileURLToPath(import.meta.url)), '..', 'issue.mjs')
const fresh = p => mkdtempSync(join(tmpdir(), p))

test('audit: a dependency cycle is reported once; a long diamond chain finishes fast (no path enumeration)', () => {
  const cyc = audit(parse('### [E1] a\nStatus: OPEN\nNeeds: E2\n\n### [E2] b\nStatus: OPEN\nNeeds: E3\n\n### [E3] c\nStatus: OPEN\nNeeds: E1\n'), {})
  const loops = cyc.filter(f => f.code === 'needs-cycle')
  assert.equal(loops.length, 1)
  assert.match(loops[0].text, /E1 -> E2 -> E3 -> E1/)
  // 30 layers of 2 tickets, each needing both tickets of the next layer: 2^30 simple paths for the old DFS.
  let md = ''
  for (let i = 1; i <= 30; i++) for (const s of ['a', 'b']) md += `### [E${i}${s === 'a' ? '0' : '1'}] t\nStatus: OPEN\nNeeds: ${i < 30 ? `E${i + 1}0, E${i + 1}1` : ''}\n\n`
  const t0 = Date.now()
  assert.ok(!audit(parse(md), {}).some(f => f.code === 'needs-cycle'))
  assert.ok(Date.now() - t0 < 2000)
})

test('claim and reopen clear Progress, ProgressAt, AliveAt and Eta', () => {
  const root = fresh('w2-issue-'); mkdirSync(join(root, 'docs'))
  const stale = id => `### [${id}] t\nStatus: OPEN\nPlain: p\nGate: g\nProgress: 50% - old\nProgressAt: 2026-01-01 10:00\nAliveAt: 2026-01-01 10:00\nEta: 2026-01-02\n\n`
  writeFileSync(join(root, 'docs', 'BACKLOG.md'), `## Timeline\n\n${stale('E1')}${stale('E2')}`)
  const run = (...a) => { try { return execFileSync(process.execPath, [ISSUE, '--root', root, ...a], { encoding: 'utf8', cwd: root, stdio: 'pipe' }) } catch (e) { return `${e.stdout}${e.stderr}` } }
  run('claim', 'E1', '--by', 'claude wt-w2')
  const md = readFileSync(join(root, 'docs', 'BACKLOG.md'), 'utf8')
  const e1 = md.slice(md.indexOf('[E1]'), md.indexOf('[E2]'))
  assert.match(e1, /CLAIMED/)
  assert.doesNotMatch(e1, /Progress|AliveAt|Eta/)
  assert.match(md.slice(md.indexOf('[E2]')), /Progress: 50%/, 'an unpicked ticket keeps its fields')
  run('reopen', 'E2')
  assert.doesNotMatch(readFileSync(join(root, 'docs', 'BACKLOG.md'), 'utf8').slice(readFileSync(join(root, 'docs', 'BACKLOG.md'), 'utf8').indexOf('[E2]')), /Progress|AliveAt|Eta/)
})

test('oracles expand: directories matched by a glob or named literally are skipped, files are kept', () => {
  const root = fresh('w2-orc-')
  mkdirSync(join(root, 'tests', 'sub.test.mjs'), { recursive: true })
  writeFileSync(join(root, 'tests', 'a.test.mjs'), 'x')
  assert.deepEqual(expand(['tests/*.test.mjs', 'tests/sub.test.mjs', 'tests/a.test.mjs'], root).map(f => f.slice(root.length + 1).replaceAll(String.fromCharCode(92), '/')), ['tests/a.test.mjs'])
})

test('lock queue: renameRetry retries EPERM then succeeds, rethrows other errors; a throw in tryAcquire leaves the queue', async () => {
  let n = 0
  renameRetry('a', 'b', { rename: () => { if (++n < 3) throw Object.assign(new Error('busy'), { code: 'EPERM' }) } })
  assert.equal(n, 3)
  assert.throws(() => renameRetry('a', 'b', { rename: () => { throw Object.assign(new Error('x'), { code: 'ENOENT' }) } }), /x/)
  const dir = fresh('w2-q-')
  await assert.rejects(acquireInQueue({ dir, key: 'k', tryAcquire: () => { throw new Error('boom') }, alive: () => true }), /boom/)
  assert.deepEqual(readdirSync(dir).filter(f => f.endsWith('.json')), [])
})

test('channel setCursor writes atomically (no temp file left) and keeps the highest cursor per key', () => {
  const dir = fresh('w2-ch-')
  setCursor('a', 5, { dir }); setCursor('b', 7, { dir }); setCursor('a', 3, { dir })
  assert.equal(cursor('a', { dir }), 5)
  assert.equal(cursor('b', { dir }), 7)
  assert.deepEqual(readdirSync(dir), ['cursors.json'])
})
