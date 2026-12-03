// Which branch a checkout is on, and which branch is its integration (default) branch: main, else master.
// Used by the oracle audit (a checkout on a feature branch is not compared with the lock) and by worktree-clean.
import { execFile, execFileSync } from 'node:child_process'
import { promisify } from 'node:util'

const quiet = { encoding: 'utf8', windowsHide: true, stdio: ['ignore', 'pipe', 'ignore'] }
const execFileAsync = promisify(execFile)

const parseBranches = (current, hasMain, hasMaster) => ({
  branch: current && current !== 'HEAD' ? current : null,
  detached: current === 'HEAD',
  main: hasMain ? 'main' : hasMaster ? 'master' : null,
})

// { branch, detached, main } or null when git cannot answer (not a repo, no git): callers then fall back to old behaviour.
export function checkoutBranch (root) {
  const git = args => execFileSync('git', args, { cwd: root, ...quiet }).trim()
  try {
    const current = git(['rev-parse', '--abbrev-ref', 'HEAD'])
    const has = name => { try { git(['rev-parse', '--verify', '--quiet', `refs/heads/${name}`]); return true } catch { return false } }
    return parseBranches(current, has('main'), has('master'))
  } catch { return null }
}

export async function checkoutBranchAsync (root) {
  const git = async args => (await execFileAsync('git', args, { cwd: root, encoding: 'utf8', windowsHide: true })).stdout.trim()
  try {
    const current = await git(['rev-parse', '--abbrev-ref', 'HEAD'])
    const has = name => git(['rev-parse', '--verify', '--quiet', `refs/heads/${name}`]).then(() => true, () => false)
    const [hasMain, hasMaster] = await Promise.all([has('main'), has('master')])
    return parseBranches(current, hasMain, hasMaster)
  } catch { return null }
}

// The "off the default branch" audit finding, or null when the checkout is on its default branch (or unknown).
export function offDefaultFinding (info) {
  if (!info?.main || info.branch === info.main) return null
  const where = info.detached ? 'a detached HEAD' : `branch \`${info.branch}\``
  return { level: 'check', code: 'oracle-branch', id: null,
    text: `checkout on ${where}, not \`${info.main}\` - skipping oracle lock comparison (the lock hashes ${info.main}; compare it from the ${info.main} checkout)`,
    suggest: null }
}
