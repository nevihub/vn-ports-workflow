import { mkdirSync, mkdtempSync, readdirSync, renameSync, rmdirSync } from 'node:fs'
import { hostname } from 'node:os'
import { join } from 'node:path'

// Publish a nonempty directory atomically. A contender can remove only the exact
// expired owner it saw. A replacement owner's directory keeps rmdir from succeeding.
export function acquireIntegrationLock (common, timeout = 15000) {
  const lock = join(common, 'vn-integration.lock')
  const pending = mkdtempSync(lock + '-')
  const prefix = hostname() + '-'
  const owner = prefix + process.pid
  mkdirSync(join(pending, owner))
  const release = dir => {
    rmdirSync(join(dir, owner))
    try { rmdirSync(dir) } catch (e) {
      if (!['ENOENT', 'ENOTEMPTY', 'EEXIST'].includes(e.code)) throw e
    }
  }
  const until = Date.now() + timeout
  try {
    for (;;) {
      try { renameSync(pending, lock); return () => release(lock) }
      catch (e) { if (!['EEXIST', 'ENOTEMPTY', 'EPERM', 'EACCES'].includes(e.code)) throw e }
      if (Date.now() >= until) throw Error('Integration busy. Inspect ' + lock)
      try {
        const entries = readdirSync(lock)
        if (!entries.length) rmdirSync(lock)
        else if (entries.length === 1 && entries[0].startsWith(prefix)) {
          const pid = Number(entries[0].slice(prefix.length))
          if (Number.isSafeInteger(pid) && pid > 0) {
            // Signal zero checks existence without sending a signal.
            try { process.kill(pid, 0) } catch (err) {
              if (err.code === 'ESRCH') {
                rmdirSync(join(lock, entries[0]))
                rmdirSync(lock)
              }
            }
          }
        }
      } catch (e) { if (!['ENOENT', 'ENOTEMPTY', 'EEXIST'].includes(e.code)) throw e }
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 100)
    }
  } catch (err) { release(pending); throw err }
}
