export interface ShutdownDeps {
  /** Send the "tracker stopped" notification. */
  notify: (reason: string) => Promise<void>
  /** Release resources (browser, timers). */
  cleanup: () => Promise<void>
  exit: (code: number) => void
  /** Max time each of notify/cleanup may take before we give up on it. */
  timeoutMs: number
}

function withTimeout(p: Promise<unknown>, ms: number): Promise<unknown> {
  return Promise.race([p, new Promise(r => setTimeout(r, ms))])
}

/**
 * Builds an idempotent shutdown function: notify → cleanup → exit.
 * Each step is time-boxed and failures are logged, so exit always happens.
 */
export function createShutdown({ notify, cleanup, exit, timeoutMs }: ShutdownDeps) {
  let inFlight: Promise<void> | null = null

  return function shutdown(reason: string, code: number): Promise<void> {
    if (inFlight) return inFlight
    inFlight = (async () => {
      try {
        await withTimeout(notify(reason), timeoutMs)
      } catch (err) {
        console.error('Shutdown notification failed:', err instanceof Error ? err.message : String(err))
      }
      try {
        await withTimeout(cleanup(), timeoutMs)
      } catch (err) {
        console.error('Cleanup failed:', err instanceof Error ? err.message : String(err))
      }
      exit(code)
    })()
    return inFlight
  }
}
