import { errorSummary } from './errors.ts'
import { sendAlert } from './notify.ts'
import type { CycleStats } from './stats.ts'
import type { RetailerChecker } from './types.ts'

type StatsSink = Pick<CycleStats, 'recordCycle' | 'recordSkip' | 'recordResult' | 'recordAlert'>

// First line only: Playwright errors append a multi-line call log with ANSI codes.
const errMessage = errorSummary

export class StockOrchestrator {
  private state: Map<string, boolean>
  private running = false

  constructor(
    private checkers: RetailerChecker[],
    private priceLimit: number,
    private stats?: StatsSink,
  ) {
    this.state = new Map(checkers.map(c => [c.name, false]))
  }

  /**
   * Runs one poll cycle. Returns false (and does nothing) if the previous
   * cycle is still in flight, so slow cycles never stack up pages/requests.
   */
  async runCycle(): Promise<boolean> {
    if (this.running) {
      this.stats?.recordSkip(Date.now())
      return false
    }
    this.running = true
    const started = Date.now()
    try {
      await this.doCycle()
      this.stats?.recordCycle(Date.now(), Date.now() - started)
      return true
    } finally {
      this.running = false
    }
  }

  private async doCycle(): Promise<void> {
    const results = await Promise.allSettled(this.checkers.map(c => c.check()))

    for (let i = 0; i < results.length; i++) {
      const settled = results[i]
      const checker = this.checkers[i]
      const now = Date.now()

      if (settled.status === 'rejected') {
        const message = errMessage(settled.reason)
        console.warn(`[${checker.name}] Check failed:`, message)
        this.stats?.recordResult(now, checker.name, { kind: 'error', message })
        continue
      }

      const result = settled.value

      if (!result.inStock) {
        this.stats?.recordResult(now, checker.name, result.blocked ? { kind: 'blocked' } : { kind: 'ok' })
        this.state.set(checker.name, false)
        continue
      }

      this.stats?.recordResult(now, checker.name, { kind: 'inStock', price: result.price })

      // In stock — check price and state before alerting
      if (result.price !== null && result.price <= this.priceLimit && !this.state.get(checker.name)) {
        try {
          await sendAlert(result)
          this.state.set(checker.name, true)
          this.stats?.recordAlert(Date.now(), checker.name, true)
        } catch (err) {
          // Leave state false so the alert is retried next cycle; keep processing others.
          console.error(`[${checker.name}] sendAlert failed:`, errMessage(err))
          this.stats?.recordAlert(Date.now(), checker.name, false)
        }
      }
    }
  }
}
