import { sendAlert } from './notify.ts'
import type { RetailerChecker } from './types.ts'

export class StockOrchestrator {
  private state: Map<string, boolean>

  constructor(
    private checkers: RetailerChecker[],
    private priceLimit: number,
  ) {
    this.state = new Map(checkers.map(c => [c.name, false]))
  }

  private running = false

  /**
   * Runs one poll cycle. Returns false (and does nothing) if the previous
   * cycle is still in flight, so slow cycles never stack up pages/requests.
   */
  async runCycle(): Promise<boolean> {
    if (this.running) return false
    this.running = true
    try {
      await this.doCycle()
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

      if (settled.status === 'rejected') {
        const reason = settled.reason
        console.warn(`[${checker.name}] Check failed:`, reason instanceof Error ? reason.message : String(reason))
        continue
      }

      const result = settled.value

      if (!result.inStock) {
        this.state.set(checker.name, false)
        continue
      }

      // In stock — check price and state before alerting
      if (result.price !== null && result.price <= this.priceLimit && !this.state.get(checker.name)) {
        try {
          await sendAlert(result)
          this.state.set(checker.name, true)
        } catch (err) {
          // Leave state false so the alert is retried next cycle; keep processing others.
          console.error(`[${checker.name}] sendAlert failed:`, err instanceof Error ? err.message : String(err))
        }
      }
    }
  }
}
