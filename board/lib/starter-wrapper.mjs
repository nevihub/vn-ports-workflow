export function wrapper (id, target, what, passRoot) {
  return `#!/usr/bin/env node
// ${what}
// The board lives in this repo under board/; games scaffolded inside it find it via ../board.
// Set VN_PORTS_BOARD to the board folder if the game repo lives elsewhere.
import { spawnSync } from 'node:child_process'
import { existsSync, readFileSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const candidates = [join(root, '..', 'board', '${target}'), join(root, 'board', '${target}')]
if (process.env.VN_PORTS_BOARD) candidates.unshift(join(process.env.VN_PORTS_BOARD, '${target}'))
const hint = join(root, '.vn-board.local')
if (existsSync(hint)) candidates.push(join(readFileSync(hint, 'utf8').trim(), '${target}'))
const shared = candidates.find(p => existsSync(p))
if (!shared) {
  console.error('the shared board was not found (../board, ./board, VN_PORTS_BOARD, or .vn-board.local)')
  process.exit(1)
}
const r = spawnSync(process.execPath, [shared, '--project', '${id}'${passRoot ? ", '--root', root" : ''}, ...process.argv.slice(2)], { stdio: 'inherit', windowsHide: true })
process.exit(r.status ?? 1)
`
}
