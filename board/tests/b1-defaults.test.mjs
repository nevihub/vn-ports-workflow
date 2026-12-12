// Batch B1: short goal/start output, kb noise filter, branch-aware oracle audit, --additive lock, --auto-merged cleanup.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { execFileSync, spawnSync } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve, sep } from 'node:path'
import { fileURLToPath } from 'node:url'
import { kbFiles } from '../lib/knowledge.mjs'
import { lock, lockAdditive, oracleFindings } from '../lib/oracles.mjs'
import { ticketsFromName, runWorktreeCleanup } from '../lib/worktree-clean.mjs'

const ISSUE = fileURLToPath(new URL('../issue.mjs', import.meta.url))
const git = (cwd, ...args) => execFileSync('git', args, { cwd, encoding: 'utf8', windowsHide: true, stdio: ['ignore', 'pipe', 'ignore'] }).trim()
const cleanup = path => {
  const target = resolve(path)
  if (!target.startsWith(resolve(tmpdir()) + sep)) throw new Error('refusing to remove a path outside the temporary directory')
  rmSync(target, { recursive: true, force: true })
}
const initRepo = (root, branch = 'main') => {
  git(root, 'init', '-b', branch)
  git(root, 'config', 'user.email', 'fixture@example.invalid')
  git(root, 'config', 'user.name', 'Fixture')
  git(root, 'add', '.')
  git(root, 'commit', '-m', 'baseline')
}

const LEDGER = [
  '# Backlog', '', '## Timeline', '',
  '### [S1] Stage', 'Tickets: E1, E2, E3', 'Weight: 100', 'Playable: yes', '',
  '### Lane E', '',
  '### [E1] first thing', 'Plain: a', 'Gate: a', 'Status: OPEN', 'Prio: P1', '',
  '### [E2] second thing', 'Plain: b', 'Gate: b', 'Status: OPEN', 'Prio: P2', '',
  '### [E3] third thing', 'Plain: c', 'Gate: c', 'Status: OPEN', 'Prio: P3', '',
].join('\n')

function gameFolder () {
  const root = mkdtempSync(join(tmpdir(), 'b1-game-'))
  mkdirSync(join(root, 'docs'))
  writeFileSync(join(root, 'docs', 'BACKLOG.md'), LEDGER)
  return root
}
const issue = (root, ...args) => spawnSync(process.execPath, [ISSUE, '--root', root, ...args], { encoding: 'utf8', cwd: root })

test('goal is the short summary by default; --full prints the whole report', () => {
  const root = gameFolder()
  try {
    const short = issue(root, 'goal')
    assert.equal(short.status, 0, short.stderr)
    assert.match(short.stdout, /^Playable:/m)
    assert.match(short.stdout, /^You are here: \[S1\]/m)
    assert.doesNotMatch(short.stdout, /Best order to run|Ready to start|Run together/)
    assert.match(short.stdout, /goal --full/)
    const full = issue(root, 'goal', '--full')
    assert.match(full.stdout, /Ready to start:/)
    assert.match(full.stdout, /Best order to run/)
    assert.ok(full.stdout.length > short.stdout.length)
  } finally { cleanup(root) }
})

test('start prints one rules line instead of the short card; --rules brings the card back and keeps IDs', () => {
  const root = gameFolder()
  try {
    const quiet = issue(root, 'start', '--by', 'test-agent', '--model', 'm', 'E1')
    assert.equal(quiet.status, 0, quiet.stderr)
    assert.doesNotMatch(quiet.stdout, /short rule card/)
    assert.match(quiet.stdout, /rules: VN-PORTS-[A-Z-]+ v\d+/) // the public copy's AGENTS.md is VN-PORTS-WORKFLOW
    assert.match(quiet.stdout, /--rules/)
    const loud = issue(root, 'start', '--by', 'test-agent', '--model', 'm', '--rules', 'E2')
    assert.equal(loud.status, 0, loud.stderr)
    assert.match(loud.stdout, /E2: CLAIMED by test-agent/)
    assert.match(loud.stdout, /---- short rule card/)
    assert.doesNotMatch(loud.stdout, /^rules: VN-PORTS/m)
    assert.match(readFileSync(join(root, 'docs', 'BACKLOG.md'), 'utf8'), /\[E2\] second thing\n(?:.*\n)*?Status: CLAIMED by test-agent/)
  } finally { cleanup(root) }
})

test('kb skips model-ranking notes, reference/ and the archives unless --all', () => {
  const root = gameFolder()
  try {
    writeFileSync(join(root, 'docs', 'BACKLOG-ARCHIVE.md'), 'old notes\n')
    writeFileSync(join(root, 'docs', 'DECISIONS-ARCHIVE.md'), 'old decisions\n')
    writeFileSync(join(root, 'docs', 'DECISIONS.md'), 'current decisions\n')
    const names = files => files.filter(f => f.label === 'g').map(f => f.path.split(/[\\/]/).at(-1))
    const def = kbFiles([{ id: 'g', root }])
    assert.deepEqual(names(def).filter(n => /ARCHIVE/.test(n)), [])
    assert.ok(names(def).includes('DECISIONS.md'))
    assert.ok(names(kbFiles([{ id: 'g', root }], { all: true })).includes('BACKLOG-ARCHIVE.md'))
    const shared = def.filter(f => f.label === 'knowledge').map(f => f.path.replace(/\\/g, '/'))
    assert.ok(shared.length > 0)
    assert.ok(shared.every(p => !/\/knowledge\/(AA|CYBER)-/i.test(p) && !/\/knowledge\/reference\//.test(p)), 'default skips AA-*, CYBER-* and reference/')
    const everything = kbFiles([], { all: true }).filter(f => f.label === 'knowledge').length
    assert.ok(everything >= shared.length)
  } finally { cleanup(root) }
})

function oracleFixture () {
  const root = mkdtempSync(join(tmpdir(), 'b1-oracle-'))
  mkdirSync(join(root, 'scripts'))
  writeFileSync(join(root, 'scripts', 'check-a.mjs'), 'a1\n')
  writeFileSync(join(root, 'scripts', 'check-b.mjs'), 'b1\n')
  initRepo(root)
  const project = { id: 'g', root, oracles: ['scripts/check-*.mjs'] }
  const file = join(root, 'lock.json')
  return { root, project, file }
}

test('audit does not compare the oracle lock from a checkout that is not on its default branch', () => {
  const { root, project, file } = oracleFixture()
  try {
    lock(project, 'user', { file })
    git(root, 'checkout', '-b', 'feature')
    writeFileSync(join(root, 'scripts', 'check-a.mjs'), 'a2 changed on a feature branch\n')
    const off = oracleFindings(project, { file })
    assert.deepEqual(off.map(f => [f.code, f.level]), [['oracle-branch', 'check']])
    assert.match(off[0].text, /checkout on branch `feature`, not `main` - skipping oracle lock comparison/)
    git(root, 'checkout', '--', '.')
    git(root, 'checkout', 'main')
    writeFileSync(join(root, 'scripts', 'check-a.mjs'), 'a2 changed on main\n')
    assert.deepEqual(oracleFindings(project, { file }).map(f => f.code), ['oracle-changed'])
  } finally { cleanup(root) }
})

test('master is the default branch when there is no main', () => {
  const root = mkdtempSync(join(tmpdir(), 'b1-master-'))
  try {
    mkdirSync(join(root, 'scripts'))
    writeFileSync(join(root, 'scripts', 'check-a.mjs'), 'a1\n')
    initRepo(root, 'master')
    const project = { id: 'g', root, oracles: ['scripts/check-*.mjs'] }
    const file = join(root, 'lock.json')
    lock(project, 'user', { file })
    writeFileSync(join(root, 'scripts', 'check-a.mjs'), 'a2\n')
    assert.deepEqual(oracleFindings(project, { file }).map(f => f.code), ['oracle-changed'])
  } finally { cleanup(root) }
})

test('oracle-lock --additive adds only new checkers and refuses any change to a locked one', () => {
  const { root, project, file } = oracleFixture()
  try {
    assert.equal(lockAdditive(project, 'worker', { file }).ok, false, 'no lock yet: the user locks first')
    lock(project, 'user', { file })
    const before = JSON.parse(readFileSync(file, 'utf8'))
    assert.deepEqual(lockAdditive(project, 'worker', { file }).refused, ['no new checker files to lock'])
    writeFileSync(join(root, 'scripts', 'check-c.mjs'), 'c1\n')
    const added = lockAdditive(project, 'worker', { file, now: Date.parse('2026-12-01T10:00:00Z') })
    assert.deepEqual(added, { ok: true, refused: [], added: ['scripts/check-c.mjs'] })
    const after = JSON.parse(readFileSync(file, 'utf8'))
    for (const [f, h] of Object.entries(before.projects.g.files)) assert.equal(after.projects.g.files[f], h, `${f} hash untouched`)
    assert.ok(after.projects.g.files['scripts/check-c.mjs'])
    assert.equal(after.projects.g.by, 'user', 'who locked the baseline is not rewritten')
    assert.equal(after.projects.g.lockedAt, before.projects.g.lockedAt)
    assert.deepEqual(after.projects.g.additive, [{ at: '2026-12-01T10:00:00.000Z', by: 'worker', files: ['scripts/check-c.mjs'] }])
    assert.deepEqual(oracleFindings(project, { file, now: Date.parse('2026-12-01T11:00:00Z') }).map(f => f.code), ['oracle-additive'])
    // a new file AND a modified locked one: refused, nothing written
    writeFileSync(join(root, 'scripts', 'check-d.mjs'), 'd1\n')
    writeFileSync(join(root, 'scripts', 'check-a.mjs'), 'a2\n')
    const snapshot = readFileSync(file, 'utf8')
    const refused = lockAdditive(project, 'worker', { file })
    assert.equal(refused.ok, false)
    assert.match(refused.refused.join('\n'), /scripts\/check-a\.mjs changed after the lock[\s\S]*needs the user/)
    assert.equal(readFileSync(file, 'utf8'), snapshot, 'a refusal writes nothing')
    // a deleted locked file is refused too
    rmSync(join(root, 'scripts', 'check-a.mjs'))
    assert.match(lockAdditive(project, 'worker', { file }).refused.join('\n'), /check-a\.mjs was deleted/)
  } finally { cleanup(root) }
})

test('ticketsFromName reads ticket IDs from a worktree folder or branch name', () => {
  assert.deepEqual(ticketsFromName('sakura-e119-proof-20261104', 'feature/e12-fix'), ['E119', 'E12'])
  assert.deepEqual(ticketsFromName('muramasa-E22-sonnet', null), ['E22'])
  assert.deepEqual(ticketsFromName('muramasa-fxmerge', 'main'), [])
})

function cleanFixture (state = 'DONE 2026-10-20', folder = 'wt-e1') {
  const root = mkdtempSync(join(tmpdir(), 'b1-clean-'))
  mkdirSync(join(root, 'docs'))
  writeFileSync(join(root, 'docs', 'BACKLOG.md'), ['# Backlog', '', '## Timeline', '', '### [S1] Stage', 'Tickets: E1', 'Weight: 100', 'Playable: yes',
    '', '## Lanes', '', '### Lane E', '', '### [E1] Ticket', 'Plain: test', 'Gate: test', `Status: ${state}`, ''].join('\n'))
  writeFileSync(join(root, '.gitignore'), '*.ignored\n')
  initRepo(root)
  const path = join(root, folder)
  git(root, 'worktree', 'add', '-b', 'candidate', path, 'HEAD')
  const repository = { id: 'r', root: 'project:fixture', integrationBranch: 'main', ledgerProject: 'fixture', candidates: [], prune: [] }
  return { root, path, repository, manifest: { repositories: [repository] }, projects: [{ id: 'fixture', root }], boardRoot: root }
}

test('--auto-merged finds a clean, merged worktree of a DONE ticket without manifest entries or attestations', () => {
  const fx = cleanFixture()
  try {
    const without = runWorktreeCleanup({ ...fx })
    assert.match(without.output.join('\n'), /no explicit candidate-to-ticket association/, 'off by default')
    const dry = runWorktreeCleanup({ ...fx, autoMerged: true })
    assert.match(dry.output.join('\n'), /ELIGIBLE .*wt-e1: all checks passed \(auto-merged: E1 DONE\); dry run only/)
    assert.ok(existsSync(fx.path), 'a dry run removes nothing')
    const applied = runWorktreeCleanup({ ...fx, autoMerged: true, apply: true })
    assert.deepEqual(applied.removed.map(p => resolve(p)), [resolve(fx.path)])
    assert.equal(existsSync(fx.path), false)
  } finally { cleanup(fx.root) }
})

test('--auto-merged refuses unmerged, unlinked, unfinished, dirty and ignored-file worktrees', () => {
  const refusal = (fx, pattern) => assert.match(runWorktreeCleanup({ ...fx, autoMerged: true }).output.join('\n'), new RegExp(`REFUSED .*: .*${pattern}`))
  let fx = cleanFixture()
  try {
    writeFileSync(join(fx.path, 'new.txt'), 'x\n')
    git(fx.path, 'add', 'new.txt')
    git(fx.path, 'commit', '-m', 'unmerged work')
    refusal(fx, 'not an ancestor of the integration branch')
  } finally { cleanup(fx.root) }
  fx = cleanFixture('DONE 2026-10-20', 'plain-folder')
  try { refusal(fx, 'no ticket ID in the worktree name') } finally { cleanup(fx.root) }
  fx = cleanFixture('CLAIMED by someone, 2026-10-20 10:00')
  try { refusal(fx, 'E1 is CLAIMED in the integration ledger') } finally { cleanup(fx.root) }
  fx = cleanFixture()
  try {
    writeFileSync(join(fx.path, 'scratch.txt'), 'x\n')
    refusal(fx, 'untracked files are present')
  } finally { cleanup(fx.root) }
  fx = cleanFixture()
  try {
    writeFileSync(join(fx.path, 'big.ignored'), 'x\n')
    refusal(fx, 'ignored files are present')
    assert.match(runWorktreeCleanup({ ...fx, autoMerged: true }).output.join('\n'), /1 auto-merged worktree\(s\) are refused only because ignored files remain/)
  } finally { cleanup(fx.root) }
})

test('a manifest entry cannot switch itself into the attestation-free path', () => {
  const fx = cleanFixture()
  try {
    fx.repository.candidates = [{ path: fx.path, tickets: ['E1'], auto: true, autoMerged: true }]
    const out = runWorktreeCleanup({ ...fx, autoMerged: true }).output.join('\n')
    assert.match(out, /REFUSED .*wt-e1: .*owner inactivity is unverified/)
    assert.ok(existsSync(fx.path))
  } finally { cleanup(fx.root) }
})
