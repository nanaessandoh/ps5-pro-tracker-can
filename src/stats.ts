// Rolling 24h record of cycle outcomes, used for the daily heartbeat summary.

const WINDOW_MS = 24 * 60 * 60 * 1000

export type ResultOutcome =
  | { kind: 'ok' }
  | { kind: 'inStock'; price: number | null }
  | { kind: 'blocked' }
  | { kind: 'error'; message: string }

type Event =
  | { t: number; type: 'cycle'; durationMs: number }
  | { t: number; type: 'skip' }
  | { t: number; type: 'result'; retailer: string; outcome: ResultOutcome }
  | { t: number; type: 'alert'; retailer: string; ok: boolean }

interface RetailerTally {
  ok: number
  error: number
  blocked: number
  inStock: number
  lowest: number | null
  lastError: string | null
}

export class CycleStats {
  private events: Event[] = []

  recordCycle(t: number, durationMs: number): void { this.push({ t, type: 'cycle', durationMs }) }
  recordSkip(t: number): void { this.push({ t, type: 'skip' }) }
  recordResult(t: number, retailer: string, outcome: ResultOutcome): void { this.push({ t, type: 'result', retailer, outcome }) }
  recordAlert(t: number, retailer: string, ok: boolean): void { this.push({ t, type: 'alert', retailer, ok }) }

  /** Number of retained events (for tests / sanity). */
  size(): number { return this.events.length }

  private push(e: Event): void {
    this.events.push(e)
    this.prune(e.t)
  }

  private prune(now: number): void {
    const cutoff = now - WINDOW_MS
    // Events are appended in time order, so drop from the front.
    let i = 0
    while (i < this.events.length && this.events[i].t < cutoff) i++
    if (i > 0) this.events.splice(0, i)
  }

  summary(now: number): string {
    this.prune(now)
    const cycles = this.events.filter((e): e is Extract<Event, { type: 'cycle' }> => e.type === 'cycle')
    const skips = this.events.filter(e => e.type === 'skip').length

    const lines: string[] = []
    if (cycles.length === 0) {
      lines.push(`No completed cycles in the last 24h${skips ? ` (${skips} skipped)` : ''}`)
    } else {
      const avgS = cycles.reduce((n, c) => n + c.durationMs, 0) / cycles.length / 1000
      lines.push(`Last 24h: ${cycles.length} cycle${cycles.length === 1 ? '' : 's'}${skips ? `, ${skips} skipped` : ''}, avg ${avgS.toFixed(1)}s`)
    }

    const tallies = new Map<string, RetailerTally>()
    for (const e of this.events) {
      if (e.type !== 'result') continue
      let t = tallies.get(e.retailer)
      if (!t) tallies.set(e.retailer, (t = { ok: 0, error: 0, blocked: 0, inStock: 0, lowest: null, lastError: null }))
      const o = e.outcome
      if (o.kind === 'ok') t.ok++
      else if (o.kind === 'blocked') t.blocked++
      else if (o.kind === 'error') { t.error++; t.lastError = o.message }
      else {
        t.ok++
        t.inStock++
        if (o.price !== null && (t.lowest === null || o.price < t.lowest)) t.lowest = o.price
      }
    }

    for (const [name, t] of tallies) {
      let line = `${name}: ${t.ok} ok`
      if (t.error || t.blocked) line += `, ${t.error} error, ${t.blocked} blocked`
      if (t.inStock) line += ` · in stock ${t.inStock}×${t.lowest !== null ? ` (lowest $${t.lowest})` : ''}`
      if (t.lastError) line += ` — last error: ${t.lastError}`
      lines.push(line)
    }

    const sent = this.events.filter((e): e is Extract<Event, { type: 'alert' }> => e.type === 'alert' && e.ok)
    const failed = this.events.filter((e): e is Extract<Event, { type: 'alert' }> => e.type === 'alert' && !e.ok)
    if (sent.length) lines.push(`Alerts sent: ${sent.length} (${[...new Set(sent.map(a => a.retailer))].join(', ')})`)
    if (failed.length) lines.push(`Alerts failed: ${failed.length} (${[...new Set(failed.map(a => a.retailer))].join(', ')})`)
    if (tallies.size > 0 && ![...tallies.values()].some(t => t.inStock)) lines.push('No stock seen')

    return lines.join('\n')
  }
}
