import { test } from 'node:test'
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { parse } from '../lib/ledger.mjs'

const ISSUE = join(dirname(fileURLToPath(import.meta.url)), '..', 'issue.mjs')
const make = lines => {
  const root = mkdtempSync(join(tmpdir(), 'release-'))
  mkdirSync(join(root, 'docs'))
  writeFileSync(join(root, 'docs', 'BACKLOG.md'), `### Lane E\n\n${lines.join('\n')}\n`)
  const run = (...a) => spawnSync(process.execPath, [ISSUE, '--root', root, ...a], { encoding: 'utf8', cwd: root })
  const items = () => parse(readFileSync(join(root, 'docs', 'BACKLOG.md'), 'utf8'))
  return { run, items }
}

test('release gives a claim back as OPEN with a note; drop refuses a claimed ticket without --force', () => {
  const { run, items } = make(['### [E1] a', 'Status: OPEN', '', '### [E2] b', 'Status: OPEN'])
  assert.equal(run('claim', 'E2', '--by', 'claude wt', '--model', 'm').status, 0)
  const drop = run('drop', 'E2', '--reason', 'giving it back')
  assert.notEqual(drop.status, 0, 'drop on a claimed ticket is refused')
  assert.match(drop.stderr, /issue -- release E2/)
  assert.equal(items().find(i => i.id === 'E2').state, 'claimed', 'refused drop changes nothing')
  const rel = run('release', 'E2', '--by', 'claude wt', '--note', 'measured; next step in HANDOFF')
  assert.equal(rel.status, 0, rel.stderr)
  const e2 = items().find(i => i.id === 'E2')
  assert.equal(e2.state, 'open')
  assert.ok(e2.notes.some(n => /released the claim of claude wt; measured/.test(n)), 'note keeps what was learned')
  assert.notEqual(run('release', 'E2').status, 0, 'an open ticket has nothing to release')
  assert.equal(run('claim', 'E2', '--by', 'x', '--model', 'm').status, 0)
  assert.equal(run('drop', 'E2', '--reason', 'not worth it', '--force').status, 0, '--force still drops on purpose')
  assert.equal(items().find(i => i.id === 'E2').state, 'dropped')
  assert.equal(run('drop', 'E1', '--reason', 'not worth it').status, 0, 'an unclaimed ticket drops as before')
})

test('a bare start names the ticket it picked and how to give it back', () => {
  const { run } = make(['### [E1] a', 'Status: OPEN', 'Gate: g', 'Plain: p'])
  const r = run('start', '--by', 'claude wt', '--model', 'm')
  assert.match(r.stdout, /no ID given: picked E1, .*release E1/)
})
