import assert from 'node:assert/strict'
import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { isCodeFile, loadEvals, logReview, parseFindings, readReviews, scoreCase, stats } from '../lib/review.mjs'

const REPORT = `FOUND 3
F1 [blocker] [new] src/engine/save.js:120 old saves fail to load. Scenario: x. Evidence: y
- **F2** [should] [pre-existing] \`web\\audio.ts:40-44\` timer not cleared. Scenario: x
F3 [nit] [new] no location given here
SCORE: 6`

test('parseFindings reads tags, paths, ranges, bullets and bold', () => {
  const f = parseFindings(REPORT)
  assert.equal(f.length, 3)
  assert.deepEqual(f[0].tags, ['blocker', 'new'])
  assert.equal(f[0].path, 'src/engine/save.js')
  assert.equal(f[0].line, 120)
  assert.equal(f[1].path, 'web/audio.ts')
  assert.deepEqual([f[1].line, f[1].lineEnd], [40, 44])
  assert.equal(f[2].path, null)
})

test('scoreCase: hit within slack, near on the right file, miss otherwise', () => {
  const c = { files: [{ path: 'src/engine/save.js', lines: [128, 131] }] }
  const f = parseFindings(REPORT)
  assert.equal(scoreCase(c, f).result, 'hit') // 120 is within 10 lines of 128
  assert.equal(scoreCase({ files: [{ path: 'src/engine/save.js', lines: [300, 310] }] }, f).result, 'near')
  assert.equal(scoreCase({ files: [{ path: 'other.js', lines: [1, 2] }] }, f).result, 'miss')
  // An absolute path in the report still matches a repo-relative case path.
  const abs = parseFindings('F1 [should] /srv/council-eval/x/src/engine/save.js:130 x')
  assert.equal(scoreCase(c, abs).result, 'hit')
})

test('isCodeFile skips docs, ledgers, lockfiles and images', () => {
  assert.equal(isCodeFile('src/a.js'), true)
  assert.equal(isCodeFile('docs/BACKLOG.md'), false)
  assert.equal(isCodeFile('HANDOFF.md'), false)
  assert.equal(isCodeFile('package-lock.json'), false)
  assert.equal(isCodeFile('web/icon.png'), false)
})

test('stats: noise for merge reviews, latest score per seat and case for evals', () => {
  const file = join(mkdtempSync(join(tmpdir(), 'review-')), 'r.jsonl')
  logReview({ kind: 'merge', found: 3, real: 2, wrong: 1, intentional: 0, minor: 0, fixed: 2, round: 1 }, file)
  logReview({ kind: 'merge', found: 0, real: 0, wrong: 0, intentional: 0, minor: 0, fixed: 0, round: 2 }, file)
  logReview({ kind: 'eval', case: 'a', seat: 'm1', result: 'miss', total: 4 }, file)
  logReview({ kind: 'eval', case: 'a', seat: 'm1', result: 'hit', total: 4 }, file)
  logReview({ kind: 'eval', case: 'b', seat: 'm1', result: 'near', total: 2 }, file)
  const out = stats(readReviews(file))
  assert.match(out, /merge: 2 reviews, 3 findings, 2 real \(67%\), 1 wrong/)
  assert.match(out, /1 one-round, 1 needed a second/)
  assert.match(out, /m1: 1\/2 found \(50%\), 1 right file only, 3\.0 findings per case/)
})

test('council-evals.json cases are well formed', () => {
  for (const c of loadEvals()) {
    assert.match(c.id, /^[a-z]+-[a-z0-9-]+$/)
    assert.match(c.base, /^[0-9a-f]{40}$/)
    assert.match(c.fix, /^[0-9a-f]{40}$/)
    assert.ok(c.scope && c.summary && c.files.length, c.id)
    for (const f of c.files) assert.ok(f.lines[0] <= f.lines[1], c.id)
  }
})
