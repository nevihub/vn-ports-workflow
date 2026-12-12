#!/usr/bin/env node
// Code review for VN-Ports (`npm run review -- <command>` in board\). What reviewers look for: knowledge/REVIEW.md.
//   brief --project <id> [--root <checkout>] [--base main] [--head HEAD]  reviewer brief for a merge batch
//   log --project <id> --kind merge|council --by <agent> --found N --real N --wrong N --intentional N --minor N
//       [--fixed N] [--round N] [--range a..b]                           record the outcome; prints the receipt
//   stats                                                                noise, rounds, council eval hit rates
//   eval list | eval prep <case> [--out dir] | eval score <case> --seat <model> --report <file> [--judge hit|miss] | eval clean <case>
import { execFileSync, spawnSync } from 'node:child_process'
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { loadProjects } from './lib/projects.mjs'
import { isCodeFile, loadEvals, logReview, parseFindings, readReviews, scoreCase, stats } from './lib/review.mjs'

const fail = msg => { console.error(`review: ${msg}`); process.exit(1) }
const argv = process.argv.slice(2)
const positional = []
const flags = {}
for (let i = 0; i < argv.length; i++) {
  const a = argv[i]
  if (a === '--') continue
  if (a.startsWith('--')) {
    const next = argv[i + 1]
    flags[a.slice(2)] = next !== undefined && !next.startsWith('--') ? argv[++i] : true
  } else positional.push(a)
}
const command = positional.shift() ?? 'help'
const projects = loadProjects()
const git = (root, ...args) => execFileSync('git', ['-C', root, ...args], { encoding: 'utf8', maxBuffer: 64 << 20 }).trim()
const REVIEW_MD = resolve(import.meta.dirname, '..', 'knowledge', 'REVIEW.md')

function projectRoot () {
  if (typeof flags.root === 'string') return resolve(flags.root)
  const p = projects.find(x => x.id === flags.project)
  if (!p?.root) fail(`unknown --project ${flags.project ?? '(missing)'}; ids: ${projects.map(x => x.id).join(', ')}`)
  return p.root
}

function defaultBranch (root) {
  for (const b of ['main', 'master']) {
    if (spawnSync('git', ['-C', root, 'rev-parse', '--verify', '--quiet', b]).status === 0) return b
  }
  fail('no main/master branch; pass --base')
}

function brief () {
  const root = projectRoot()
  const head = typeof flags.head === 'string' ? flags.head : 'HEAD'
  const base = typeof flags.base === 'string' ? flags.base : defaultBranch(root)
  const mb = git(root, 'merge-base', base, head)
  const headSha = git(root, 'rev-parse', head)
  if (mb === headSha) fail(`${head} has nothing that ${base} lacks`)
  const files = git(root, 'diff', '--name-only', mb, headSha).split('\n').filter(Boolean)
  const code = files.filter(isCodeFile)
  const commits = git(root, 'log', '--format=%h %s', `${mb}..${headSha}`).split('\n')
  const tickets = [...new Set(commits.join(' ').match(/\b[A-Z]\d{1,4}\b/g) ?? [])]
  const stat = code.length ? git(root, 'diff', '--shortstat', mb, headSha, '--', ...code) : ''
  const range = `${mb.slice(0, 10)}..${headSha.slice(0, 10)}`
  console.log(`Range ${range} (${commits.length} commits, tickets ${tickets.join(' ') || 'none named'})`)
  if (!code.length) {
    console.log('SKIP: no code changed (docs, ledger or images only). No review needed; say "review skipped: no code" in the merge commit.')
    return
  }
  const big = code.length > 40
  console.log(`Code: ${stat}${big ? ' - large batch: brief the reviewer on the riskiest files first' : ''}\n`)
  console.log(`----- reviewer brief (send whole; the reviewer gets no other history) -----
Read-only code review of one merge batch of a web port of a visual novel. Do not edit, commit, push,
file tickets, post anywhere, start subagents, run browsers/QA/benchmarks, or stop any process.
Repo: ${root}
Range: ${mb}..${headSha}
Diff: git -C "${root}" diff ${mb} ${headSha} -- <file>
Changed code files (${code.length}):
${code.map(f => '  ' + f).join('\n')}
First read ${REVIEW_MD}: what counts as wrong in this project and the exact report format.
Read callers and surrounding code before claiming a bug. Never open ignored game-data folders; never print
story text or dialogue; cite file:line instead. You may run fast read-only commands (git, grep, npm test).
Report only real failures a player or the port would hit. Reply in the REVIEW.md format, starting with FOUND <n>.
-----`)
}

function logCmd () {
  const kind = flags.kind
  if (!['merge', 'council'].includes(kind)) fail('--kind merge|council')
  if (typeof flags.by !== 'string') fail('--by <agent>')
  const n = k => (flags[k] === undefined ? 0 : Number(flags[k]))
  const entry = { kind, project: flags.project ?? null, by: flags.by, range: flags.range ?? null,
    found: n('found'), real: n('real'), wrong: n('wrong'), intentional: n('intentional'), minor: n('minor'),
    fixed: n('fixed'), round: n('round') || 1 }
  for (const [k, v] of Object.entries(entry)) if (typeof v === 'number' && !(v >= 0)) fail(`--${k} must be a number`)
  const sorted = entry.real + entry.wrong + entry.intentional + entry.minor
  if (sorted !== entry.found) fail(`real+wrong+intentional+minor = ${sorted}, but --found ${entry.found}: sort every finding`)
  if (entry.fixed > entry.real) fail('--fixed is more than --real')
  logReview(entry)
  const parts = [`${entry.real} real${entry.real ? ` (${entry.fixed} fixed, ${entry.real - entry.fixed} filed)` : ''}`]
  for (const k of ['wrong', 'intentional', 'minor']) if (entry[k]) parts.push(`${entry[k]} ${k === 'minor' ? 'not worth it' : k}`)
  console.log(`Review: ${kind} review round ${entry.round} by ${entry.by}, ${entry.found ? `${entry.found} found: ${parts.join(', ')}` : 'clean'}.`)
}

// Snapshots go outside every repo: COUNCIL_EVAL_DIR, else the system temp folder.
const EVAL_ROOT = process.env.COUNCIL_EVAL_DIR || join(tmpdir(), 'council-eval')
const MARK = '.council-eval'
function evalOut (id) {
  const out = typeof flags.out === 'string' ? resolve(flags.out) : join(EVAL_ROOT, id)
  return out
}
function evalCase (id) {
  const c = loadEvals().find(x => x.id === id)
  if (!c) fail(`unknown case ${id}; see \`review eval list\``)
  return c
}

function evalCmd () {
  const sub = positional.shift()
  if (sub === 'list') {
    for (const c of loadEvals()) console.log(`${c.id}  [${c.kind}] ${c.project}  scope ${c.scope}`)
    return
  }
  const id = positional.shift() ?? fail('case id missing')
  const c = evalCase(id)
  const out = evalOut(id)
  if (sub === 'prep') {
    const p = projects.find(x => x.id === c.project)
    if (!p?.root) fail(`project ${c.project} not found`)
    if (existsSync(out)) fail(`${out} exists; \`review eval clean ${id}\` first`)
    mkdirSync(out, { recursive: true })
    writeFileSync(join(out, MARK), `${id}\n`)
    // A snapshot without .git, so a seat cannot read the fix from history.
    const tar = join(out, '..', `${id}.tar`)
    git(p.root, 'archive', '--format=tar', '-o', tar, c.base)
    // Windows' own tar: Git Bash's GNU tar reads a drive letter like `D:` as a remote host.
    const winTar = join(process.env.SystemRoot ?? '', 'System32', 'tar.exe')
    const x = spawnSync(existsSync(winTar) ? winTar : 'tar', ['-xf', tar, '-C', out], { stdio: 'inherit' })
    rmSync(tar, { force: true })
    if (x.status !== 0) fail('tar extract failed')
    // Ledgers and handoffs can name the open bug; a reviewer gets code only.
    for (const f of ['docs', 'HANDOFF.md', 'STATUS.md']) rmSync(join(out, f), { recursive: true, force: true })
    console.log(`Snapshot of ${c.project} at ${c.base.slice(0, 10)} in ${out}
----- council brief fields (use the council skill's brief) -----
Repo: ${out}  HEAD: snapshot (no git history, no node_modules; read code only, run nothing)
Scope: ${c.scope}  Look for: bugs
Known check results: not run (snapshot)
-----
Save each seat's full reply to a file, then: npm run review -- eval score ${id} --seat <model> --report <file>`)
    return
  }
  if (sub === 'score') {
    if (typeof flags.seat !== 'string' || typeof flags.report !== 'string') fail('--seat <model> --report <file>')
    const findings = parseFindings(readFileSync(flags.report, 'utf8'))
    const r = scoreCase(c, findings)
    // The lead may overrule the line match after reading the finding (--judge hit|miss), e.g. same bug, other line.
    if (flags.judge !== undefined && !['hit', 'miss'].includes(flags.judge)) fail('--judge hit|miss')
    const result = flags.judge ?? r.result
    logReview({ kind: 'eval', case: id, seat: flags.seat, result, auto: r.result, total: r.total, rank: r.finding?.n ?? null })
    console.log(`${flags.seat} on ${id}: ${result.toUpperCase()}${flags.judge ? ` (judged; line match said ${r.result})` : ''}${r.finding ? ` (F${r.finding.n} ${r.finding.path}:${r.finding.line})` : ''}, ${r.total} findings`)
    if (result === 'near') console.log(`Right file, wrong lines. Read F${r.finding.n} against the case summary; re-run with --judge hit or --judge miss.`)
    return
  }
  if (sub === 'clean') {
    if (!existsSync(out)) return console.log(`${out} already gone`)
    if (!existsSync(join(out, MARK))) fail(`${out} has no ${MARK} marker; not removing a folder this tool did not make`)
    rmSync(out, { recursive: true, force: true })
    console.log(`removed ${out}`)
    return
  }
  fail('eval list | prep <case> | score <case> --seat <model> --report <file> | clean <case>')
}

if (command === 'brief') brief()
else if (command === 'log') logCmd()
else if (command === 'stats') console.log(stats(readReviews()))
else if (command === 'eval') evalCmd()
else console.log(readFileSync(new URL(import.meta.url), 'utf8').split('\n').slice(1, 7).map(l => l.replace(/^\/\/ ?/, '')).join('\n'))
