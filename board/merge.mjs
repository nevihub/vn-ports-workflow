// Local integration. The agent reviews the queued commit and runs check on a development worker.
import { execFileSync } from 'node:child_process'
import { existsSync, readFileSync, writeFileSync, realpathSync } from 'node:fs'
import { hostname } from 'node:os'
import { join, resolve } from 'node:path'
import { acquireIntegrationLock } from './lib/integration-lock.mjs'
import { checkoutBranch } from './lib/git-branch.mjs'

const [action, path, arg, receipt, review] = process.argv.slice(2)
const requireOk = (ok, message) => { if (!ok) throw Error(message) }
const git = (cwd, ...args) => execFileSync('git', args, { cwd, windowsHide: true, encoding: 'utf8',
  stdio: ['ignore', 'pipe', 'pipe'], maxBuffer: 16 << 20 }).trim()
const pkg = dir => JSON.parse(readFileSync(join(dir, 'package.json'), 'utf8'))
const modes = new Map([['vn-ports', 'root'], ['vn-ports-board', 'board'], ['vn-ports-workflow', 'public']])
function mode (dir) {
  if (existsSync(join(dir, 'docs/BACKLOG.md'))) return 'game'
  const kind = modes.get(pkg(dir).name)
  requireOk(kind, 'Unknown repository')
  return kind
}
function clean (dir) {
  requireOk(realpathSync.native(git(dir, 'rev-parse', '--show-toplevel')) === realpathSync.native(dir), 'Expected repository root')
  requireOk(!git(dir, 'status', '--porcelain', '--untracked-files=all'), 'Uncommitted changes in ' + dir)
  for (const name of ['MERGE_HEAD', 'CHERRY_PICK_HEAD', 'REVERT_HEAD', 'rebase-apply', 'rebase-merge', 'sequencer']) {
    requireOk(!existsSync(git(dir, 'rev-parse', '--path-format=absolute', '--git-path', name)), 'Finish the current Git operation first')
  }
}
function checks (kind, scripts) {
  if (kind === 'game') return [scripts.firewall ? 'firewall' : 'audit:firewall', 'check:merge']
  return [kind === 'public' ? 'test:all' : 'test']
}
function check (dir, tree, output) {
  const policy = new URL('../scripts/worker-policy.json', import.meta.url)
  const excluded = existsSync(policy) ? JSON.parse(readFileSync(policy, 'utf8')).noRunHosts : []
  requireOk(!excluded.includes(hostname().toLowerCase()) && hostname().toLowerCase() !== process.env.VN_PORTS_NO_RUN_HOST?.toLowerCase() && process.env.VN_PORTS_NO_RUN !== '1', 'Use a development worker')
  const kind = mode(dir)
  const verify = () => {
    clean(dir)
    requireOk(tree === git(dir, 'rev-parse', 'HEAD^{tree}') && tree === git(dir, 'write-tree'), 'Worker tree mismatch')
  }
  verify()
  const scripts = pkg(dir).scripts
  const commands = checks(kind, scripts)
  for (const name of commands) {
    requireOk(scripts[name], 'Missing required script ' + name)
    const win = process.platform === 'win32'
    execFileSync(win ? 'cmd.exe' : 'npm', [...(win ? ['/d', '/c', 'npm'] : []), 'run', name],
      { cwd: dir, stdio: 'inherit', windowsHide: true })
    verify()
  }
  writeFileSync(output, JSON.stringify({ tree, kind, commands, passed: true, at: Date.now() }) + '\n', { flag: 'wx' })
}
function integrate (dir, source) {
  const kind = mode(dir)
  const target = git(dir, 'branch', '--show-current')
  requireOk(target && target === (kind === 'board' ? 'board/maintainer-view' : checkoutBranch(dir)?.main), 'Wrong integration branch')
  const common = p => realpathSync.native(git(p, 'rev-parse', '--path-format=absolute', '--git-common-dir'))
  const unlock = acquireIntegrationLock(common(dir))
  try {
    clean(dir)
    const base = git(dir, 'rev-parse', 'HEAD')
    const branch = git(dir, 'check-ref-format', '--branch', source)
    requireOk(branch === source && branch !== target, 'Expected a different local branch')
    const ref = 'refs/heads/' + branch
    const head = git(dir, 'rev-parse', '--verify', ref)
    const queue = 'refs/vn-ports/queue/' + branch
    const validate = () => {
      clean(dir)
      requireOk(git(dir, 'branch', '--show-current') === target && git(dir, 'rev-parse', 'HEAD') === base &&
        git(dir, 'rev-parse', ref) === head, 'Branch moved, queue again')
      for (const block of git(dir, 'worktree', 'list', '--porcelain').split(/\r?\n\r?\n/)) {
        if (block.split(/\r?\n/).includes('branch ' + ref)) clean(block.split(/\r?\n/)[0].slice(9))
      }
    }
    validate()
    requireOk(git(dir, 'merge-base', base, head) !== head, 'Already integrated')
    if (action === 'queue') {
      const tree = git(dir, 'merge-tree', '--write-tree', base, head)
      const commit = git(dir, 'commit-tree', tree, '-p', base, '-p', head, '-m', 'Candidate for ' + branch)
      git(dir, 'update-ref', queue, commit)
      console.log(JSON.stringify({ kind, branch, target, base, head, queue, commit, tree }))
      return
    }
    const commit = git(dir, 'rev-parse', '--verify', queue)
    requireOk(git(dir, 'show', '-s', '--format=%P', commit) === base + ' ' + head, 'Stale candidate, queue again')
    const tree = git(dir, 'rev-parse', commit + '^{tree}')
    requireOk(git(dir, 'merge-tree', '--write-tree', base, head) === tree, 'Merge result changed')
    const evidence = JSON.parse(readFileSync(receipt, 'utf8'))
    const expected = checks(kind, JSON.parse(git(dir, 'show', commit + ':package.json')).scripts)
    requireOk(evidence.passed === true && evidence.tree === tree && evidence.kind === kind &&
      JSON.stringify(evidence.commands) === JSON.stringify(expected), 'No matching check receipt')
    requireOk(/^Review: \S[^\r\n]+$/.test(review ?? ''), 'Missing review receipt')
    const message = ['Merge ' + branch + ' into ' + target, '', review, 'Checks: ' + expected.join(', ') + ' passed on ' + tree].join('\n')
    const merged = git(dir, 'commit-tree', tree, '-p', base, '-p', head, '-m', message)
    validate()
    git(dir, 'merge', '--ff-only', '--no-overwrite-ignore', merged)
    requireOk(git(dir, 'rev-parse', 'HEAD') === merged, 'Verify integration tip')
    git(dir, 'update-ref', '-d', queue, commit)
    console.log('Integrated ' + merged)
  } finally { unlock() }
}
try {
  requireOk(['queue', 'check', 'land'].includes(action) && path && arg, 'Usage: merge queue <primary> <branch> | check <worker> <tree> <receipt> | land <primary> <branch> <receipt> "Review: ..."')
  if (action === 'check') check(resolve(path), arg, resolve(receipt))
  else integrate(resolve(path), arg)
} catch (e) { console.error('Merge stopped:', e.message.split('\n')[0]); process.exitCode = 1 }
