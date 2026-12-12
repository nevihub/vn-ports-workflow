import { execFileSync } from 'node:child_process'
import { existsSync, readFileSync, realpathSync } from 'node:fs'
import { dirname, isAbsolute, join, relative, resolve, sep } from 'node:path'
import { fileURLToPath } from 'node:url'
import { checkoutBranch } from './lib/git-branch.mjs'
import { loadProjects } from './lib/projects.mjs'
import { currentStateFiles, documentSizeFinding } from './lib/document-size.mjs'
import { parse } from './lib/ledger.mjs'
import { documentationFindings, health, inventory, selectMachine, syncSummary } from './lib/operations.mjs'

const board = dirname(fileURLToPath(import.meta.url))
const base = dirname(board)
const projects = loadProjects()
const [command, ...args] = process.argv.slice(2)
function fail (reason) { console.error(reason); process.exit(1) }
if (command === 'health') {
  const report = { at: new Date().toISOString(), documentation: documentationFindings(base), root: inventory(base), board: inventory(board), sync: syncSummary(join(base, '.public-sync/state.json')), games: projects.map(p => health(p)) }
  console.log(JSON.stringify(report, null, 2))
  process.exit(0)
}
const [id, ...rest] = args
const project = projects.find(p => p.id === id)
if (!project) fail('Specify a registered project ID')
if (command === 'workspace') {
  const [branch, path] = rest
  if (!project.root || rest.length !== 2 || !/^[A-Za-z0-9][A-Za-z0-9_./-]+$/.test(branch) || !isAbsolute(path) || existsSync(path)) fail('Expected <project> <new-branch> <absolute-new-path>')
  const dir = realpathSync.native(dirname(path))
  const fromBase = relative(realpathSync.native(base), dir)
  if (!isAbsolute(fromBase) && fromBase !== '..' && !fromBase.startsWith('..' + sep)) fail('Choose a directory outside the workspace')
  const main = checkoutBranch(project.root)?.main
  if (!main) fail('No main or master branch found')
  execFileSync('git', ['worktree', 'add', '-b', branch, resolve(path), 'refs/heads/' + main], { cwd: project.root, stdio: 'inherit', windowsHide: true })
  console.log('Created only the requested game checkout. Pass --root', resolve(path), 'to begin.')
  process.exit(0)
}
const flags = new Map()
const tickets = []
for (let i = 0; i < rest.length; i++) {
  const key = rest[i]
  if (!key.startsWith('--')) { tickets.push(key); continue }
  const value = rest[++i]
  if (!value?.trim() || value.startsWith('--') || flags.has(key)) fail('Missing or repeated value for ' + key)
  flags.set(key, value)
}
const required = command === 'begin' ? ['--by', '--model'] : command === 'finish' ? ['--note', '--before', '--after', '--evidence'] : []
if (!['begin', 'finish', 'context'].includes(command) || [...flags.keys()].some(k => ![...required, '--root'].includes(k)) ||
    required.some(k => !flags.has(k)) || (command !== 'begin' && tickets.length !== 1) || tickets.some(t => !/^(?!U)[A-Z]{1,2}\d+$/.test(t))) {
  fail('Expected ' + command + ' <project> <ticket> ' + required.join(' ') + ' [--root <checkout>]')
}
const root = flags.has('--root') ? resolve(flags.get('--root')) : project.root
if (!root || !existsSync(join(root, 'docs/BACKLOG.md'))) fail('Missing checkout or ledger')
const read = name => readFileSync(join(root, name), 'utf8')
const git = (...a) => execFileSync('git', a, { cwd: root, encoding: 'utf8', windowsHide: true }).trim()
const identity = dir => execFileSync('git', ['rev-parse', '--path-format=absolute', '--git-common-dir'], { cwd: dir, encoding: 'utf8', windowsHide: true }).trim()
if (!project.root || identity(root) !== identity(project.root) || realpathSync.native(git('rev-parse', '--show-toplevel')) !== realpathSync.native(root)) fail('Checkout does not belong to project')
const run = (exe, argv) => {
  try { execFileSync(exe, argv, { cwd: root, stdio: 'inherit', windowsHide: true }) } catch (e) { process.exit(e.status || 1) }
}
const issue = (...a) => run(process.execPath, [join(board, 'issue.mjs'), '--project', id, '--root', root, ...a])
const items = parse(read('docs/BACKLOG.md'))
for (const ticket of tickets) if (!items.some(i => i.id === ticket)) fail('Unknown ticket ' + ticket)
const fields = required.flatMap(k => [k, flags.get(k)])
if (command === 'context') {
  const { id, state, title, plain, gate, needs, proof, owner, progress } = items.find(i => i.id === tickets[0])
  console.log(JSON.stringify({ id, state, title, plain, gate, needs, proof, owner, progress }, null, 2))
} else if (command === 'begin') {
  const machines = process.env.VN_PORTS_MACHINES
  const worker = machines ? selectMachine(JSON.parse(machines)) : null
  if (machines && !worker) fail('No eligible worker in current load report')
  console.log('Worker:', worker ?? 'Check live loads before running jobs. Default to the Mac mini.')
  console.log('Checkout:', root, git('status', '--short', '--branch'))
  if (git('status', '--porcelain')) fail('Use a clean dedicated checkout before claiming')
  issue('start', ...fields, ...tickets)
} else {
  if (process.env.VN_PORTS_NO_RUN === '1') fail('Run finish on a development worker')
  if (items.find(i => i.id === tickets[0]).state !== 'claimed') fail('Claim the ticket before finishing')
  const docs = currentStateFiles({ ...project, root })
  if (!docs.length) fail('Missing handoff')
  for (const { path, label } of docs) {
    const problem = documentSizeFinding(label, readFileSync(path, 'utf8'))
    if (problem) fail(problem.text)
  }
  const scripts = JSON.parse(read('package.json')).scripts
  const firewall = ['firewall', 'audit:firewall'].find(k => scripts?.[k])
  if (!firewall) fail('Missing firewall')
  if (process.platform === 'win32') run('cmd.exe', ['/d', '/c', 'npm', 'run', firewall])
  else run('npm', ['run', firewall])
  issue('done', tickets[0], ...fields)
  issue('audit')
}
