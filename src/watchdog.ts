import { sendNotification } from './notify.ts'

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
        await sendNotification({
          title: '⚠️ PS5 Tracker Stalled',
          message: `No completed cycle in ${Math.round(ageMs / 60000)} min\nLast cycle: ${since}`,
          priority: 4,
          tags: ['warning'],
        })
      } else {
        await sendNotification({
          title: '✅ PS5 Tracker Recovered',
          message: `Cycles resumed\nLast cycle: ${lastCycleRef.timestamp!.toISOString()}`,
          priority: 4,
          tags: ['white_check_mark'],
        })
      }
      stalled = isStale // only flip after a successful send, so failures retry
    } catch (err) {
      console.error('Watchdog notification failed:', err instanceof Error ? err.message : String(err))
    } finally {
      sending = false
    }
  }

  const id = setInterval(() => { void check() }, checkEveryMs)
  id.unref?.()
  return () => clearInterval(id)
}
