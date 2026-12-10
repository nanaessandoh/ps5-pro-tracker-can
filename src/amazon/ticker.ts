import { errorSummary } from '../errors.ts'

/** Never start two ticks closer together than this, whatever the delay says. */
export const MIN_GAP_MS = 50

export interface TickerOptions {
  tick: () => Promise<void>
  /** Ticks allowed to run at once. */
  maxInFlight: number
  /** Minimum time from one start to the next; read again before every start. */
  delayMs: () => number
}

/**
 * Starts the first tick at once, then a tick whenever fewer than `maxInFlight` are
 * running and `delayMs()` (at least MIN_GAP_MS) has passed since the last start.
 * With one in flight this is fixed-rate polling: the interval runs from the start
 * of a tick, and a tick longer than the interval is followed at once.
 */
export function startTicker(o: TickerOptions): { stop(): void } {
  let inFlight = 0
  let lastStart = Number.NEGATIVE_INFINITY
  let timer: ReturnType<typeof setTimeout> | null = null
  let stopped = false

  const wait = () => Math.max(0, lastStart + Math.max(o.delayMs(), MIN_GAP_MS) - Date.now())

  function schedule(): void {
    if (stopped || timer !== null || inFlight >= o.maxInFlight) return
    const left = wait()
    // setTimeout(0) waits at least 1 ms; start now when nothing is left to wait.
    if (left === 0) fire()
    else timer = setTimeout(fire, left)
  }

  function fire(): void {
    timer = null
    if (stopped || inFlight >= o.maxInFlight) return
    // The delay may have grown (backoff) since this start was scheduled.
    const left = wait()
    if (left > 0) {
      timer = setTimeout(fire, left)
      return
    }
    inFlight++
    lastStart = Date.now()
    o.tick()
      .catch(err => console.error(`[amazon] tick error: ${errorSummary(err)}`))
      .finally(() => {
        inFlight--
        schedule()
      })
    schedule()
  }

  fire()
  return {
    stop() {
      stopped = true
      if (timer !== null) clearTimeout(timer)
      timer = null
    },
  }
}
