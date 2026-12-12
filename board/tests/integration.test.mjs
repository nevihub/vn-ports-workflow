import { test } from 'node:test'
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { hostname, tmpdir } from 'node:os'
import { join } from 'node:path'
import { acquireIntegrationLock } from '../lib/integration-lock.mjs'
import { fileURLToPath } from 'node:url'

import { workerAllowed } from '../lib/worker-policy.mjs'

test('worker policy respects mixed case exclusions and refuses invalid settings', t => {
  const root = mkdtempSync(join(tmpdir(), 'vn-policy-'))
  t.after(() => rmSync(root, { recursive: true, force: true }))
  const file = join(root, 'policy.json')
  assert.equal(workerAllowed(file), true)
  assert.equal(workerAllowed(file, true), false)
  for (const value of ['{', '{}', '{"noRunHosts":[42]}', JSON.stringify({ noRunHosts: [hostname().toUpperCase()] })]) {
    writeFileSync(file, value)
    assert.equal(workerAllowed(file), false)
  }
  writeFileSync(file, '{"noRunHosts":[]}')
  assert.equal(workerAllowed(file, true), true)
})

const script = fileURLToPath(new URL('../merge.mjs', import.meta.url))
test('local integration preserves both histories and refuses conflicts, dirty targets and outdated receipts', t => {
  const root = mkdtempSync(join(tmpdir(), 'vn-integrate-'))
  t.after(() => rmSync(root, { recursive: true, force: true }))
  const repo = join(root, 'main')
  const worker = join(root, 'worker')
  const receipt = join(root, 'receipt')
  mkdirSync(join(repo, 'docs'), { recursive: true })
  const exec = (cmd, ...args) => execFileSync(cmd, args, { cwd: repo, encoding: 'utf8', stdio: 'pipe',
    env: { ...process.env, GIT_AUTHOR_NAME: 'Fixture', GIT_AUTHOR_EMAIL: 'test@example.invalid', GIT_COMMITTER_NAME: 'Fixture', GIT_COMMITTER_EMAIL: 'test@example.invalid' } }).trim()
  const git = (...args) => exec('git', ...args)
  const cli = (...args) => exec(process.execPath, script, ...args)
  const commit = text => { writeFileSync(join(repo, 'data'), text); git('add', '.'); git('commit', '-qm', text) }
  git('init', '-q', '-b', 'main')
  writeFileSync(join(repo, 'docs/BACKLOG.md'), '# Example')
  writeFileSync(join(repo, 'package.json'), JSON.stringify({ scripts: { firewall: 'node -v', 'check:merge': 'node -v' } }))
  commit('base')
  git('switch', '-qc', 'task')
  commit('task')
  git('switch', '-q', 'main')
  const queue = () => JSON.parse(cli('queue', repo, 'task'))
  const q = queue()
  git('worktree', 'add', '--detach', worker, q.commit)
  assert.throws(() => cli('check', worker, q.base, receipt))
  assert.throws(() => execFileSync(process.execPath, [script, 'check', worker, q.tree, receipt], {
    stdio: 'pipe', env: { ...process.env, VN_PORTS_NO_RUN_HOST: hostname() }
  }), e => e.stderr.toString().includes('Use a development worker'))
  cli('check', worker, q.tree, receipt)
  const land = () => cli('land', repo, 'task', receipt, 'Review: fixture clean')
  assert.throws(() => cli('land', repo, 'task', receipt))
  writeFileSync(join(repo, 'data'), 'local edit')
  assert.throws(land)
  writeFileSync(join(repo, 'data'), 'base')
  git('commit', '--allow-empty', '-qm', 'moved')
  assert.throws(land)
  const next = queue()
  assert.equal(next.tree, q.tree)
  land()
  assert.equal(git('show', '-s', '--format=%P'), next.base + ' ' + q.head)
  assert.throws(land)
  git('switch', '-qc', 'other')
  commit('other')
  git('switch', '-q', 'main')
  commit('new base')
  assert.throws(() => cli('queue', repo, 'other'))
  assert.equal(git('status', '--porcelain'), '')
})

test('a dead owner is recovered while live contenders remain excluded', t => {
  const dir = mkdtempSync(join(tmpdir(), 'vn-lock-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const pid = execFileSync(process.execPath, ['-p', 'process.pid'], { encoding: 'utf8' }).trim()
  mkdirSync(join(dir, 'vn-integration.lock', hostname() + '-' + pid), { recursive: true })
  const release = acquireIntegrationLock(dir, 3000)
  assert.throws(() => acquireIntegrationLock(dir, 50), /Integration busy/)
  release()
  acquireIntegrationLock(dir)()
})
