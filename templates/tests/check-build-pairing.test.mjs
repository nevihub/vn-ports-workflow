// Tests for scripts/check-build-pairing.mjs on tiny hand-built wasm modules (no game data, no toolchain).
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import {
  buildStamps, cacheControlFor, checkBuild, emscriptenImportKeys, glueExportNames, isLongLived, parseHeaders, versionStamps
} from '../scripts/check-build-pairing.mjs'

const leb = n => { const out = []; do { let b = n & 0x7f; n >>>= 7; if (n) b |= 0x80; out.push(b) } while (n); return out }
const str = s => { const b = [...Buffer.from(s)]; return [...leb(b.length), ...b] }
const section = (id, body) => [id, ...leb(body.length), ...body]
const vec = items => [...leb(items.length), ...items.flat()]

// Module with function imports env.<name> and function exports <name>, all of type () -> ().
function wasm(imports, exports) {
  const type = section(1, vec([[0x60, 0, 0]]))
  const imp = section(2, vec(imports.map(n => [...str('env'), ...str(n), 0x00, 0])))
  const fn = section(3, vec(exports.map(() => [0])))
  const exp = section(7, vec(exports.map((n, i) => [...str(n), 0x00, ...leb(imports.length + i)])))
  const code = section(10, vec(exports.map(() => [2, 0, 0x0b])))
  return Buffer.from([0, 0x61, 0x73, 0x6d, 1, 0, 0, 0, ...type, ...imp, ...fn, ...exp, ...code])
}

const glue = (imports, exports) =>
  `var wasmImports={${imports.map((n, i) => (i % 2 ? n : `${n}:_f${i}`)).join(',')}};` +
  exports.map(n => `_${n}=wasmExports["${n}"];`).join('')

function site(files) {
  const dir = mkdtempSync(join(tmpdir(), 'pairing-'))
  for (const [name, body] of Object.entries(files)) {
    mkdirSync(join(dir, name, '..'), { recursive: true })
    writeFileSync(join(dir, name), body)
  }
  return dir
}

test('matching build passes; host default caching is fine', t => {
  const dir = site({ 'engine/game.wasm': wasm(['a', 'b'], ['main', 'malloc']), 'engine/game.js': glue(['a', 'b'], ['main', 'malloc']) })
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const r = checkBuild({ dist: dir, wasm: [], pairs: {} })
  assert.equal(r.ok, true, JSON.stringify(r.results))
})

test('old glue with new wasm fails on a missing import and a missing export', t => {
  const dir = site({ 'game.wasm': wasm(['a', 'b', 'c'], ['main']), 'game.js': glue(['a', 'b'], ['main', 'gone']) })
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const [r] = checkBuild({ dist: dir, wasm: [], pairs: {} }).results
  assert.match(r.problems.join('\n'), /1 wasm import\(s\) not provided.*env\.c/)
  assert.match(r.problems.join('\n'), /reads 1 export\(s\) the wasm lacks: gone/)
})

test('immutable wasm needs a loader stamp equal to its content hash', t => {
  const bin = wasm(['a'], ['main'])
  const sha1 = createHash('sha1').update(bin).digest('hex').slice(0, 10)
  const headers = '/game.wasm\n  Cache-Control: public, max-age=31536000, immutable\n/game.js\n  Cache-Control: no-cache\n'
  const base = { 'game.wasm': bin, 'game.js': glue(['a'], ['main']), _headers: headers }
  const run = worker => {
    const dir = site({ ...base, 'worker.js': worker })
    try { return checkBuild({ dist: dir, wasm: [], pairs: {} }) } finally { rmSync(dir, { recursive: true, force: true }) }
  }
  assert.match(run('importScripts("game.js")').results[0].problems.join(), /no loader adds a content version/)
  assert.match(run(`locateFile: f => f + (f === 'game.wasm' ? '?v=deadbeef00' : '')`).results[0].problems.join(), /stale stamp/)
  assert.equal(run(`locateFile: f => f + (f === 'game.wasm' ? '?v=${sha1}' : '')`).ok, true)
  assert.equal(run(`fetch("game.wasm?v=${sha1}")`).ok, true)
})

test('content-hashed file names are checked against the content', t => {
  const bin = wasm([], ['main'])
  const h = createHash('sha256').update(bin).digest('hex').slice(0, 12)
  const headers = '/*.wasm\n  Cache-Control: public, max-age=31536000, immutable\n'
  const ok = site({ [`game.${h}.wasm`]: bin, 'game.js': glue([], ['main']), _headers: headers })
  const bad = site({ 'game.0123456789ab.wasm': bin, 'game.js': glue([], ['main']), _headers: headers })
  t.after(() => { rmSync(ok, { recursive: true, force: true }); rmSync(bad, { recursive: true, force: true }) })
  assert.equal(checkBuild({ dist: ok, wasm: [], pairs: {} }).ok, true)
  assert.match(checkBuild({ dist: bad, wasm: [], pairs: {} }).results[0].problems.join(), /does not match its content/)
})

test('build stamp: --stamp writes it, a glue stamped for another wasm fails, --require-stamp needs one', t => {
  const imports = ['a'], exports = ['main']
  const dir = site({ 'game.wasm': wasm(imports, exports), 'game.js': glue(imports, exports) })
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const opts = { dist: dir, wasm: [], pairs: {} }
  assert.equal(checkBuild({ ...opts, requireStamp: true }).ok, false)
  assert.equal(checkBuild({ ...opts, stamp: true }).ok, true)
  assert.equal(checkBuild({ ...opts, stamp: true }).ok, true) // re-stamping replaces, never duplicates
  assert.equal(buildStamps(readFileSync(join(dir, 'game.js'), 'utf8')).length, 1)
  assert.equal(checkBuild({ ...opts, requireStamp: true }).ok, true)
  // Same import/export names, different build: only the stamp can tell.
  writeFileSync(join(dir, 'game.wasm'), wasm(imports, [...exports, 'extra']))
  const [r] = checkBuild(opts).results
  assert.match(r.problems.join(), /build stamp for a different game\.wasm/)
})

test('helpers: import keys, export names, headers, stamps', () => {
  assert.deepEqual([...emscriptenImportKeys('x;var wasmImports={a:_a,fd_write,"q":f(1,2),b:{c:1}};')], ['a', 'fd_write', 'q', 'b'])
  assert.equal(emscriptenImportKeys('no glue here'), null)
  assert.deepEqual([...glueExportNames('wasmExports["a"];wasmExports.b;wasmExports[\'c\']')], ['a', 'b', 'c'])
  const rules = parseHeaders('# c\n/engine/*\n  Cache-Control: no-cache\n/game/:v/:f\n  Cache-Control: max-age=31536000\n')
  assert.equal(cacheControlFor(rules, '/engine/x.wasm'), 'no-cache')
  assert.equal(isLongLived(cacheControlFor(rules, '/game/1/a')), true)
  assert.equal(isLongLived(cacheControlFor(rules, '/game/1/a/b')), false)
  assert.equal(isLongLived('public, max-age=0, must-revalidate'), false)
  assert.deepEqual(versionStamps('a.wasm', ['"a.wasm?v=abcdef12"', "f==='a.wasm'?'?v=0011aabb':''"]), ['abcdef12', '0011aabb'])
})
