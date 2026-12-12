import { test } from 'node:test'
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'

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
