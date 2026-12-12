import { readFileSync } from 'node:fs'
import { hostname } from 'node:os'

export function workerAllowed (file, required = false) {
  const host = hostname().toLowerCase()
  if (process.env.VN_PORTS_NO_RUN === '1' || process.env.VN_PORTS_NO_RUN_HOST?.toLowerCase() === host) return false
  try {
    const { noRunHosts } = JSON.parse(readFileSync(file, 'utf8'))
    return Array.isArray(noRunHosts) && noRunHosts.every(name =>
      typeof name === 'string' && name.trim() && name.trim().toLowerCase() !== host)
  } catch (error) {
    return !required && error.code === 'ENOENT'
  }
}
