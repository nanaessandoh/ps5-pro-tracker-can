const DEFAULT_POLL_INTERVAL_MS = 60000
const MIN_POLL_INTERVAL_MS = 10000

// setInterval treats NaN/0/negative as 1ms, which would hammer every retailer.
export function parsePollInterval(raw: string | undefined): number {
  if (raw === undefined || raw.trim() === '') return DEFAULT_POLL_INTERVAL_MS
  if (!/^\d+$/.test(raw.trim())) {
    throw new Error(`POLL_INTERVAL_MS must be a whole number of milliseconds, got "${raw}"`)
  }
  const ms = Number(raw.trim())
  if (ms < MIN_POLL_INTERVAL_MS) {
    throw new Error(`POLL_INTERVAL_MS must be at least ${MIN_POLL_INTERVAL_MS}, got ${ms}`)
  }
  return ms
}

const DEFAULT_MEMORY_WARN_MB = 1500
// Below V8's ~4 GB default heap limit, so the guard restarts before a heap OOM crash.
const DEFAULT_MEMORY_RESTART_MB = 3000
const MIN_MEMORY_MB = 100

function parseMb(env: Record<string, string | undefined>, key: string, fallback: number): number {
  const raw = env[key]
  if (raw === undefined || raw.trim() === '') return fallback
  if (!/^\d+$/.test(raw.trim())) throw new Error(`${key} must be a whole number of MB, got "${raw}"`)
  const mb = Number(raw.trim())
  if (mb < MIN_MEMORY_MB) throw new Error(`${key} must be at least ${MIN_MEMORY_MB}, got ${mb}`)
  return mb
}

export function parseMemoryLimits(env: Record<string, string | undefined>): { warnMb: number; restartMb: number } {
  const warnMb = parseMb(env, 'MEMORY_WARN_MB', DEFAULT_MEMORY_WARN_MB)
  const restartMb = parseMb(env, 'MEMORY_RESTART_MB', DEFAULT_MEMORY_RESTART_MB)
  if (restartMb <= warnMb) {
    throw new Error(`MEMORY_RESTART_MB (${restartMb}) must be greater than MEMORY_WARN_MB (${warnMb})`)
  }
  return { warnMb, restartMb }
}
