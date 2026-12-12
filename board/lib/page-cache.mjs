import { readFileSync } from 'node:fs'

const cache = new Map()
const fnv = text => {
  let h = 0x811c9dc5
  for (let i = 0; i < text.length; i++) { h ^= text.charCodeAt(i); h = Math.imul(h, 0x01000193) }
  return (h >>> 0).toString(16)
}

export function cachedPage (path) {
  // Equal-length writes can share timestamps. Compare the shell itself before reusing its version.
  const shell = readFileSync(path, 'utf8')
  const hit = cache.get(path)
  if (hit?.shell === shell) return hit
  const entry = { shell, version: fnv(shell) }
  cache.set(path, entry)
  return entry
}

export function pageCacheSize () { return cache.size }
