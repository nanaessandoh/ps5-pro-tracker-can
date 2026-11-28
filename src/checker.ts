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

  async runCycle(): Promise<void> {
    const results = await Promise.allSettled(this.checkers.map(c => c.check()))

    for (let i = 0; i < results.length; i++) {
      const settled = results[i]
      const checker = this.checkers[i]

      if (settled.status === 'rejected') {
        console.warn(`[${checker.name}] Check failed:`, (settled.reason as Error).message)
        continue
      }

      const result = settled.value

      if (!result.inStock) {
        this.state.set(checker.name, false)
        continue
      }

      // In stock — check price and state before alerting
      if (result.price !== null && result.price <= this.priceLimit && !this.state.get(checker.name)) {
        await sendAlert(result)
        this.state.set(checker.name, true)
      }
    }
  }
}
