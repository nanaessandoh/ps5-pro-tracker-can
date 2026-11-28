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
