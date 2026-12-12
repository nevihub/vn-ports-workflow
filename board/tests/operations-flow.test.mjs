import { test } from 'node:test'
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { parse } from '../lib/ledger.mjs'

test('fresh game supports the documented start, release, begin, context and proof-backed finish', t => {
  const base = mkdtempSync(join(tmpdir(), 'vn-onboard-'))
  t.after(() => rmSync(base, { force: true, recursive: true }))
  const board = join(base, 'board')
  mkdirSync(board)
  mkdirSync(join(base, 'knowledge'))
  writeFileSync(join(base, 'AGENTS.md'), '# Rules')
  writeFileSync(join(base, 'knowledge/DEFAULTS.md'), '# Defaults')
  const source = dirname(dirname(fileURLToPath(import.meta.url)))
  for (const name of ['lib', 'issue.mjs', 'new-port.mjs', 'operations.mjs']) cpSync(join(source, name), join(board, name), { recursive: true })
  writeFileSync(join(board, 'projects.json'), '{"projects":[]}')
  const game = join(base, 'Sample')
  const run = (cwd, ...argv) => execFileSync(process.execPath, argv, { cwd, encoding: 'utf8', windowsHide: true,
    env: { ...process.env, VN_PORTS_BOARD: board, VN_PORTS_MACHINES: '', GIT_AUTHOR_NAME: 'Example', GIT_COMMITTER_NAME: 'Example',
      GIT_AUTHOR_EMAIL: 'fixture@example.invalid', GIT_COMMITTER_EMAIL: 'fixture@example.invalid' } })
  run(base, 'board/new-port.mjs', 'sample', 'Sample', 'KiriKiri')
  assert.ok(!readFileSync(join(game, 'scripts/backlog.mjs'), 'utf8').includes(board))
  const issue = (...a) => run(game, 'scripts/backlog.mjs', ...a)
  const op = (cmd, ...a) => run(base, 'board/operations.mjs', cmd, 'sample', ...a)
  const who = ['--by', 'agent checkout', '--model', 'example']
  const current = () => parse(readFileSync(join(game, 'docs/BACKLOG.md'), 'utf8')).find(i => i.id === 'R2')
  const outside = mkdtempSync(join(tmpdir(), 'vn-one-game-'))
  t.after(() => rmSync(outside, { recursive: true, force: true }))
  const checkout = join(outside, 'sample')
  assert.throws(() => op('workspace', 'task/bad', join(base, 'nested')))
  op('workspace', 'task/one', checkout)
  assert.equal(JSON.parse(op('context', 'R2', '--root', checkout)).state, 'open')
  op('begin', 'R2', ...who)
  assert.equal(JSON.parse(op('context', 'R2')).state, 'claimed')
  issue('release', 'R2')
  assert.equal(current().state, 'open')
  issue('start', ...who)
  assert.equal(current().state, 'claimed')
  issue('proof', 'R2', 'npm run firewall')
  const evidence = ['--note', 'Checked', '--before', 'Pending', '--after', 'Verified']
  assert.throws(() => op('finish', 'R2', ...evidence))
  assert.equal(current().state, 'claimed')
  op('finish', 'R2', ...evidence, '--evidence', 'Fixture firewall passed')
  assert.equal(current().state, 'done')
})
