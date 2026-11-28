import { sendAlert } from './notify.ts'

export interface WatchdogOptions {
  /** Alert when no cycle has completed for longer than this. */
  thresholdMs: number
  /** How often to check. */
  checkEveryMs: number
}

/**
 * In-process stall detector: alerts once when the last completed cycle is
 * older than thresholdMs, and once more when cycles resume.
 * Cannot detect a dead process — use the healthcheck ping for that.
 * Returns a stop function.
 */
export function startStallWatchdog(
  lastCycleRef: { timestamp: Date | null },
  { thresholdMs, checkEveryMs }: WatchdogOptions,
): () => void {
  const startedAt = Date.now()
  let stalled = false
  let sending = false

  const check = async () => {
    if (sending) return
    const last = lastCycleRef.timestamp?.getTime() ?? startedAt
    const ageMs = Date.now() - last
    const isStale = ageMs > thresholdMs

    if (isStale === stalled) return

    sending = true
    try {
      if (isStale) {
        const since = lastCycleRef.timestamp ? lastCycleRef.timestamp.toISOString() : 'startup (no cycles yet)'
        await sendAlert(
          { retailer: `⚠️ No completed cycle in ${Math.round(ageMs / 60000)} min`, inStock: false, price: null, url: `Last cycle: ${since}` },
          '⚠️ PS5 Tracker Stalled',
        )
      } else {
        await sendAlert(
          { retailer: '✅ Cycles resumed', inStock: false, price: null, url: `Last cycle: ${lastCycleRef.timestamp!.toISOString()}` },
          '✅ PS5 Tracker Recovered',
        )
      }
      stalled = isStale // only flip after a successful send, so failures retry
    } catch (err) {
      console.error('Watchdog sendAlert failed:', err instanceof Error ? err.message : String(err))
    } finally {
      sending = false
    }
  }

  const id = setInterval(() => { void check() }, checkEveryMs)
  id.unref?.()
  return () => clearInterval(id)
}
