#!/usr/bin/env node
// Checks that a built web player ships an engine .wasm and the JS glue that loads it from the SAME build,
// and that a returning player cannot keep an old copy of either from the browser cache.
//
// Why: a new glue with an old wasm (or the reverse) fails before the game starts ("import ... is not a
// function", LinkError), and a year-long cached wasm kept Hatsuyuki players on an old engine for several
// deploys (LESSONS 2026-11-01). Idea from kirikiroid2-web tests/web/web_release_asset_pair.test.mjs.
//
// Matching import/export names alone cannot prove two files came from one build (two builds can share
// them). So the build also runs this script with --stamp, which writes the wasm's own sha256 into the
// glue as a comment; the check then fails a glue stamped for any other wasm, and --require-stamp fails
// a glue with no stamp. A browser load (the QA runner's `expect` step) covers the deployed site.
//
// Usage: node scripts/check-build-pairing.mjs [--dist dist] [--wasm path/in/dist.wasm ...]
//        [--pair engine.wasm=glue.js ...] [--stamp] [--require-stamp] [--json out.json]
// Without --wasm it looks for *.wasm in dist and one folder below. Exit 0 = every check passed,
// 1 = a pairing or cache problem, 2 = bad usage or nothing to check.
import { createHash } from 'node:crypto'
import { existsSync, readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs'
import { basename, dirname, join, relative, resolve, sep } from 'node:path'
import { fileURLToPath } from 'node:url'

const TEXT_EXT = /\.(m?js|html)$/i
const MAX_TEXT_BYTES = 8 * 1024 * 1024
const LONG_CACHE_SECONDS = 3600

export function parseArgs(argv) {
  const opts = { dist: 'dist', wasm: [], pairs: {}, json: null, stamp: false, requireStamp: false }
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i]
    const next = () => {
      const v = argv[++i]
      if (v === undefined || v.startsWith('--')) throw new Error(`missing value for ${a}`)
      return v
    }
    if (a === '--dist') opts.dist = next()
    else if (a === '--wasm') opts.wasm.push(next())
    else if (a === '--pair') {
      const [w, g] = next().split('=')
      if (!w || !g) throw new Error('--pair needs engine.wasm=glue.js')
      opts.pairs[w.replace(/\\/g, '/')] = g.replace(/\\/g, '/')
    } else if (a === '--json') opts.json = next()
    else if (a === '--stamp') opts.stamp = true
    else if (a === '--require-stamp') opts.requireStamp = true
    else throw new Error(`unknown argument ${a}`)
  }
  return opts
}

function toPosix(p) { return p.split(sep).join('/') }

function findWasm(dist) {
  const out = []
  for (const name of readdirSync(dist)) {
    const full = join(dist, name)
    const st = statSync(full)
    if (st.isFile() && name.endsWith('.wasm')) out.push(name)
    else if (st.isDirectory()) {
      for (const inner of readdirSync(full)) {
        if (inner.endsWith('.wasm') && statSync(join(full, inner)).isFile()) out.push(`${name}/${inner}`)
      }
    }
  }
  return out.sort()
}

function textFiles(dist) {
  const out = []
  const walk = (dir, depth) => {
    for (const name of readdirSync(dir)) {
      const full = join(dir, name)
      const st = statSync(full)
      if (st.isDirectory()) { if (depth < 1) walk(full, depth + 1) }
      else if (TEXT_EXT.test(name) && st.size <= MAX_TEXT_BYTES) out.push(full)
    }
  }
  walk(dist, 0)
  return out
}

// Keys of the object literal assigned to wasmImports (Emscripten glue), e.g. {a:_foo,fd_write,b:_bar}.
export function emscriptenImportKeys(glue) {
  const m = /wasmImports\s*=\s*\{/.exec(glue)
  if (!m) return null
  let depth = 0, start = m.index + m[0].length - 1, end = -1
  for (let i = start; i < glue.length; i++) {
    const c = glue[i]
    if (c === '{' || c === '(' || c === '[') depth++
    else if (c === '}' || c === ')' || c === ']') { depth--; if (depth === 0) { end = i; break } }
  }
  if (end < 0) return null
  const body = glue.slice(start + 1, end)
  const keys = new Set()
  let level = 0, part = ''
  const flush = () => {
    const s = part.trim()
    part = ''
    if (!s) return
    const km = /^(?:"([^"]+)"|'([^']+)'|([A-Za-z_$][\w$]*))\s*(?::|$)/.exec(s)
    if (km) keys.add(km[1] ?? km[2] ?? km[3])
  }
  for (const c of body) {
    if (c === '{' || c === '(' || c === '[') level++
    else if (c === '}' || c === ')' || c === ']') level--
    if (c === ',' && level === 0) flush()
    else part += c
  }
  flush()
  return keys
}

// Export names the glue reads from the instance: wasmExports["x"], wasmExports.x, wasmExports['x'].
export function glueExportNames(glue) {
  const names = new Set()
  const re = /wasmExports(?:\[\s*["']([^"']+)["']\s*\]|\.([A-Za-z_$][\w$]*))/g
  for (const m of glue.matchAll(re)) names.add(m[1] ?? m[2])
  return names
}

// Cloudflare Pages _headers: path rules (literal, one * splat, :placeholder segments) with header lines.
export function parseHeaders(text) {
  const rules = []
  let cur = null
  for (const raw of text.split(/\r?\n/)) {
    if (!raw.trim() || raw.trim().startsWith('#')) continue
    if (!/^\s/.test(raw)) { cur = { path: raw.trim(), headers: [] }; rules.push(cur); continue }
    const i = raw.indexOf(':')
    if (cur && i > 0) cur.headers.push([raw.slice(0, i).trim().toLowerCase(), raw.slice(i + 1).trim()])
  }
  return rules
}

function ruleMatches(rulePath, urlPath) {
  if (/^https?:/.test(rulePath)) return false
  const re = '^' + rulePath.split(/(\*|:[A-Za-z]\w*)/).map(t =>
    t === '*' ? '.*' : t.startsWith(':') && t.length > 1 ? '[^/]+' : t.replace(/[.+?^${}()|[\]\\]/g, '\\$&')).join('') + '$'
  return new RegExp(re).test(urlPath)
}

export function cacheControlFor(rules, urlPath) {
  return rules.filter(r => ruleMatches(r.path, urlPath))
    .flatMap(r => r.headers.filter(([k]) => k === 'cache-control').map(([, v]) => v)).join(', ')
}

export function isLongLived(cc) {
  const v = cc.toLowerCase()
  if (!v || /no-cache|no-store/.test(v)) return false
  if (v.includes('immutable')) return true
  const age = /(?:s-)?max-age\s*=\s*(\d+)/.exec(v)
  return !!age && Number(age[1]) >= LONG_CACHE_SECONDS
}

const STAMP_RE = /\/\* vn-build-wasm (\S+) sha256:([0-9a-f]{16}) \*\/\n?/g
export const stampLine = (wasmRel, buf) =>
  `/* vn-build-wasm ${wasmRel} sha256:${createHash('sha256').update(buf).digest('hex').slice(0, 16)} */\n`

// Build stamps in a glue: [{ wasm, hash }].
export function buildStamps(glue) {
  return [...glue.matchAll(STAMP_RE)].map(m => ({ wasm: m[1], hash: m[2] }))
}

// Returns the glue text with this wasm's stamp replaced (or appended).
export function applyStamp(glue, wasmRel, buf) {
  const kept = glue.replace(STAMP_RE, m => (m.includes(` ${wasmRel} `) ? '' : m))
  return (kept.endsWith('\n') ? kept : kept + '\n') + stampLine(wasmRel, buf)
}

function hashes(buf) {
  return [createHash('sha1').update(buf).digest('hex'), createHash('sha256').update(buf).digest('hex')]
}

function stampMatches(stamp, buf) {
  const s = stamp.toLowerCase()
  return s.length >= 8 && hashes(buf).some(h => h.startsWith(s))
}

// Version stamps that loaders attach to a file name: name?v=<hex>, or 'name' ... '?v=<hex>' within one expression.
export function versionStamps(name, texts) {
  const esc = name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
  const re = new RegExp(`${esc}(?:\\?v=|["'][^;\\n]{0,80}?\\?v=)([0-9a-fA-F]{6,64})`, 'g')
  const found = []
  for (const t of texts) for (const m of t.matchAll(re)) found.push(m[1])
  return found
}

function glueFor(wasmRel, dist, pairs) {
  if (pairs[wasmRel]) return pairs[wasmRel]
  const dir = dirname(wasmRel) === '.' ? '' : dirname(wasmRel) + '/'
  const stem = basename(wasmRel, '.wasm')
  const candidates = [stem, stem.replace(/\.[0-9a-f]{6,64}$/i, '')]
  for (const c of candidates) if (existsSync(join(dist, dir + c + '.js'))) return dir + c + '.js'
  return null
}

function cacheCheck(rel, buf, rules, texts, problems, notes) {
  const urlPath = '/' + rel
  const cc = cacheControlFor(rules, urlPath)
  if (!isLongLived(cc)) { notes.push(`${rel}: revalidated (${cc || 'host default'})`); return }
  const hashed = /\.([0-9a-f]{8,64})\.(?:wasm|m?js)$/i.exec(basename(rel))
  if (hashed) {
    if (stampMatches(hashed[1], buf)) notes.push(`${rel}: long-cached, file name carries its content hash`)
    else problems.push(`${rel}: long-cached and the hash in its file name does not match its content`)
    return
  }
  const stamps = versionStamps(basename(rel), texts)
  if (!stamps.length) {
    problems.push(`${rel}: served "${cc}" but no loader adds a content version (?v=<hash>); returning players can keep an old copy`)
    return
  }
  const bad = [...new Set(stamps.filter(s => !stampMatches(s, buf)))]
  if (bad.length) problems.push(`${rel}: version stamp ${bad.join(', ')} does not match the file's sha1/sha256 (stale stamp)`)
  else notes.push(`${rel}: long-cached, loader stamp matches content`)
}

export function checkBuild(opts) {
  const dist = resolve(opts.dist)
  if (!existsSync(dist)) return { ok: false, usage: `dist folder not found: ${opts.dist}` }
  const wasmList = opts.wasm.length ? opts.wasm.map(w => w.replace(/\\/g, '/')) : findWasm(dist)
  if (!wasmList.length) return { ok: false, usage: `no .wasm found in ${opts.dist}` }
  const headersPath = join(dist, '_headers')
  const rules = existsSync(headersPath) ? parseHeaders(readFileSync(headersPath, 'utf8')) : []
  const texts = textFiles(dist).map(f => readFileSync(f, 'utf8'))
  const results = []
  for (const rel of wasmList) {
    const problems = [], notes = []
    const wasmPath = join(dist, rel)
    if (!existsSync(wasmPath)) { results.push({ wasm: rel, problems: ['file missing'], notes }); continue }
    const buf = readFileSync(wasmPath)
    let mod
    try { mod = new WebAssembly.Module(buf) } catch (e) {
      results.push({ wasm: rel, problems: [`not a valid wasm module: ${e.message}`], notes }); continue
    }
    const imports = WebAssembly.Module.imports(mod)
    const exports = new Set(WebAssembly.Module.exports(mod).map(e => e.name))
    const glueRel = glueFor(rel, dist, opts.pairs)
    if (!glueRel) problems.push('no JS glue found next to it (pass --pair engine.wasm=glue.js)')
    else {
      let glue = readFileSync(join(dist, glueRel), 'utf8')
      if (opts.stamp) {
        glue = applyStamp(glue, rel, buf)
        writeFileSync(join(dist, glueRel), glue)
        notes.push(`stamped ${glueRel} with ${rel}'s sha256`)
      }
      const want = stampLine(rel, buf).trim()
      const mine = buildStamps(glue).filter(s => s.wasm === rel)
      if (mine.length && !mine.every(s => `/* vn-build-wasm ${s.wasm} sha256:${s.hash} */` === want)) {
        problems.push(`${glueRel} carries a build stamp for a different ${rel} (glue and wasm come from different builds)`)
      } else if (mine.length) notes.push(`${glueRel} build stamp matches ${rel}`)
      else if (opts.requireStamp) problems.push(`${glueRel} has no build stamp for ${rel} (run with --stamp at the end of the build)`)
      else notes.push(`no build stamp in ${glueRel} (add --stamp to the build, then --require-stamp to the check)`)
      const keys = emscriptenImportKeys(glue)
      const missing = keys
        ? imports.filter(i => !keys.has(i.name))
        : imports.filter(i => !glue.includes(i.name))
      if (missing.length) problems.push(`${missing.length} wasm import(s) not provided by ${glueRel}: ${missing.slice(0, 8).map(i => i.module + '.' + i.name).join(', ')}`)
      else notes.push(`${imports.length} imports provided by ${glueRel} (${keys ? 'wasmImports keys' : 'name search'})`)
      const wanted = glueExportNames(glue)
      const absent = [...wanted].filter(n => !exports.has(n))
      if (absent.length) problems.push(`${glueRel} reads ${absent.length} export(s) the wasm lacks: ${absent.slice(0, 8).join(', ')}`)
      else notes.push(`${wanted.size} exports read by the glue exist in the wasm`)
      cacheCheck(glueRel, readFileSync(join(dist, glueRel)), rules, texts, problems, notes)
    }
    cacheCheck(rel, buf, rules, texts, problems, notes)
    results.push({ wasm: rel, glue: glueRel, problems, notes })
  }
  if (!rules.length) results.forEach(r => r.notes.push('no _headers in dist: host default caching assumed'))
  return { ok: results.every(r => !r.problems.length), dist: toPosix(relative(process.cwd(), dist)) || '.', results }
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  let opts
  try { opts = parseArgs(process.argv.slice(2)) } catch (e) { console.error(`check-build-pairing: ${e.message}`); process.exit(2) }
  const report = checkBuild(opts)
  if (report.usage) { console.error(`check-build-pairing: ${report.usage}`); process.exit(2) }
  for (const r of report.results) {
    console.log(`${r.problems.length ? 'FAIL' : 'ok  '} ${r.wasm}`)
    for (const p of r.problems) console.log(`     problem: ${p}`)
    for (const n of r.notes) console.log(`     ${n}`)
  }
  if (opts.json) writeFileSync(opts.json, JSON.stringify(report, null, 2) + '\n')
  console.log(report.ok ? 'check-build-pairing: pass' : 'check-build-pairing: FAIL')
  process.exit(report.ok ? 0 : 1)
}
