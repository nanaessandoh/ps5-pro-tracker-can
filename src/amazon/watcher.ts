import { errorSummary } from '../errors.ts'
import type { AmazonConfig } from './config.ts'
import type { Lock } from './lock.ts'
import { SOLD_OUT_AT_CHECKOUT, type PurchaseOutcome } from './buyer.ts'
import { parseProductPage, isBuyable, type ProductState } from './parse.ts'
import type { Notification } from '../notify.ts'

export interface WatcherDeps {
  config: AmazonConfig
  fetchProduct: (asin: string) => Promise<string>
  /** Gets the HTML of the check that found stock (hybrid/direct buy from it). */
  purchase: (asin: string, productHtml: string) => Promise<PurchaseOutcome>
  lock: Lock
  notify: (n: Notification) => Promise<void>
  now?: () => number
}

export type WatcherStatus = 'watching' | 'backoff' | 'loggedOut' | 'locked' | 'dryRunLatched'

const TITLE = '🛒 Amazon Auto-Buy'
const MAX_BACKOFF_MS = 300000
// First backoff step when the poll interval is tiny or 0 (doubling 0 stays 0).
// 10s ran an hour with no blocks in the Nov 30 spike.
const MIN_BACKOFF_MS = 10000
const WINDOW_MS = 24 * 3600 * 1000
const RATE_WINDOW_MS = 10 * 60 * 1000
const RATE_MAX = 3
const FETCH_FAIL_TICKS = 3
const LOGGED_OUT_MESSAGE = 'Amazon session signed out. Run `npm run amazon:login`, sign in, then restart.'

type EventKind = 'check' | 'blocked' | 'error' | 'attempt'
type Sticky = 'loggedOut' | 'dryRunLatched'
type Fetched = { asin: string; state: ProductState; html: string } | { asin: string; error: unknown }
// Weight of the newest check in the average check time.
const AVG_WEIGHT = 0.2

const link = (asin: string) => `https://www.amazon.ca/dp/${asin}`

/** Sent when Amazon asks the bank to verify the payment after Place order. */
export function bankCheckNotification(asin: string): Notification {
  return {
    title: `${TITLE} Enter Bank PIN`,
    message: `Amazon is verifying the payment for ${asin} with your bank. Enter the PIN from your banking app in the Chrome window on the Mac.`,
    priority: 5,
    click: 'https://www.amazon.ca/gp/css/order-history',
  }
}
const errMsg = errorSummary

export class AmazonWatcher {
  private readonly deps: WatcherDeps
  private readonly now: () => number
  // Ticks running now (up to config.parallelChecks), and whether a purchase is.
  private inFlight = 0
  private buying = false
  // Shutting down: no new checks, no new purchases.
  private stopped = false
  // Ticks are numbered as they start. A clean result ends backoff only if its tick
  // started after the block was seen: an older, slower check proves nothing.
  private tickSeq = 0
  private blockedSeq = -1
  private avgCheckMs: number | null = null
  // Sticky latches survive until restart; lockHeld mirrors the lock file and may come and go.
  private sticky: Sticky | null = null
  private lockHeld = false
  private backoff = false
  private delayMs: number
  private lockedNotified = false
  private blockedNotified = false
  private loggedOutNotified = false
  private purchaseTimes: number[] = []
  // Per ASIN: no Detected/Attempt Failed notifications until this time (phantom stock).
  private quietUntil = new Map<string, number>()
  private events: { t: number; kind: EventKind }[] = []
  private lastCheck: number | null = null
  private failedTicks = 0
  private fetchFailNotified = false

  constructor(deps: WatcherDeps) {
    this.deps = deps
    this.now = deps.now ?? Date.now
    this.delayMs = deps.config.pollMs
  }

  /** True while a tick (fetches and any purchase) is in progress. */
  busy(): boolean {
    return this.inFlight > 0 || this.buying
  }

  /** True only while a purchase runs. Checks alone may be cut short; a purchase may not. */
  purchasing(): boolean {
    return this.buying
  }

  /** For shutdown: later ticks do nothing and checks in flight start no purchase. A running purchase finishes. */
  stop(): void {
    this.stopped = true
  }

  /**
   * Time from one tick start to the next. In backoff, the backoff delay. Otherwise
   * AMAZON_POLL_MS, or the average check time spread over the parallel checks if
   * that is longer (so N checks in flight finish one every avg/N ms).
   */
  nextDelayMs(): number {
    if (this.backoff) return this.delayMs
    const { pollMs, parallelChecks } = this.deps.config
    return Math.max(pollMs, Math.round((this.avgCheckMs ?? 0) / parallelChecks))
  }

  status(): WatcherStatus {
    return this.lockHeld ? 'locked' : (this.sticky ?? (this.backoff ? 'backoff' : 'watching'))
  }

  // ok is false when the tick could not check Amazon at all (every fetch failed, or
  // the tick threw); callers must not treat it as a healthy check.
  // Up to config.parallelChecks ticks may run at once; extra ticks, and ticks while a
  // purchase runs, return at once without fetching.
  async tick(): Promise<{ ok: boolean }> {
    if (this.stopped || this.inFlight >= this.deps.config.parallelChecks || this.buying) return { ok: true }
    this.inFlight++
    const seq = ++this.tickSeq
    try {
      return { ok: await this.run(seq) }
    } catch (err) {
      console.error(`[amazon] tick failed: ${errMsg(err)}`)
      return { ok: false }
    } finally {
      this.inFlight--
    }
  }

  private async run(seq: number): Promise<boolean> {
    const { config, fetchProduct, lock } = this.deps

    const held = lock.read()
    if (held !== null) {
      this.lockHeld = true
      if (!this.lockedNotified) {
        this.lockedNotified = true
        await this.send({
          title: `${TITLE} Locked`,
          message: `Lock file present (${held.state}, asin ${held.asin}, order ${held.orderId ?? 'unknown'}). Not watching. Delete ~/.ps5-amazon-purchased to re-arm.`,
          priority: 4,
        })
      }
      return true
    }
    if (this.lockHeld) {
      this.lockHeld = false
      this.lockedNotified = false
    }

    const ms: number[] = []
    const settled = await Promise.allSettled(
      config.asins.map(async (a, i) => {
        const start = this.now()
        try {
          return await fetchProduct(a)
        } finally {
          ms[i] = this.now() - start
        }
      }),
    )
    const t = this.now()
    console.log(
      `[amazon] fetch ${settled.map((r, i) => `${config.asins[i]} ${ms[i]}ms ${r.status === 'fulfilled' ? `${Math.round(r.value.length / 1024)}KB ok` : 'failed'}`).join(', ')}`,
    )
    const slowest = Math.max(...ms)
    this.avgCheckMs = this.avgCheckMs === null ? slowest : (1 - AVG_WEIGHT) * this.avgCheckMs + AVG_WEIGHT * slowest
    // Another tick started a purchase while this one fetched (its results are stale), or shutting down.
    if (this.buying || this.stopped) return true
    const fetched: Fetched[] = settled.map((r, i) =>
      r.status === 'fulfilled'
        ? { asin: config.asins[i], state: parseProductPage(r.value), html: r.value }
        : { asin: config.asins[i], error: r.reason },
    )

    if (fetched.every((f) => 'error' in f)) {
      await this.allFetchesFailed(t, fetched)
      return false
    }
    this.failedTicks = 0
    this.fetchFailNotified = false

    let blocked = false
    let loggedOut = false
    for (const f of fetched) {
      this.record(t, 'check')
      if ('error' in f) {
        this.record(t, 'error')
        console.warn(`[amazon] ${f.asin} fetch failed: ${errMsg(f.error)}`)
      } else if (f.state.kind === 'blocked') {
        blocked = true
        this.record(t, 'blocked')
        console.warn(`[amazon] ${f.asin} blocked: ${f.state.reason}`)
      } else if (f.state.kind === 'loggedOut') {
        loggedOut = true
      }
    }
    this.lastCheck = t

    await this.updateBackoff(blocked, seq)

    if (loggedOut) {
      this.sticky = 'loggedOut'
      if (!this.loggedOutNotified) {
        this.loggedOutNotified = true
        await this.send({ title: `${TITLE} Logged Out`, message: LOGGED_OUT_MESSAGE, priority: 4 })
      }
    }
    if (this.sticky !== null) return true

    for (const f of fetched) {
      if ('error' in f || !isBuyable(f.state, f.asin, config.maxItemPrice)) continue
      // lockHeld: an order (or uncertain order) happened while this check was in flight.
      if (this.buying || this.stopped || this.lockHeld) return true
      await this.attempt(f.asin, f.state, f.html)
      return true
    }
    return true
  }

  // Nothing was checked: no lastCheck, no backoff reset, no Recovered.
  private async allFetchesFailed(t: number, fetched: Fetched[]): Promise<void> {
    let last: unknown = null
    for (const f of fetched) {
      this.record(t, 'error')
      if ('error' in f) {
        last = f.error
        console.warn(`[amazon] ${f.asin} fetch failed: ${errMsg(f.error)}`)
      }
    }
    this.failedTicks++
    if (this.failedTicks >= FETCH_FAIL_TICKS && !this.fetchFailNotified) {
      this.fetchFailNotified = true
      await this.send({
        title: `${TITLE} Fetch Failing`,
        message: `Every product fetch failed for ${this.failedTicks} checks in a row (last error: ${errMsg(last)}). The browser or network may be down.`,
        priority: 4,
      })
    }
  }

  private async updateBackoff(blocked: boolean, seq: number): Promise<void> {
    if (blocked) {
      this.blockedSeq = this.tickSeq
      this.backoff = true
      this.delayMs = Math.min(Math.max(this.delayMs * 2, MIN_BACKOFF_MS), MAX_BACKOFF_MS)
      if (!this.blockedNotified) {
        this.blockedNotified = true
        await this.send({
          title: `${TITLE} Blocked`,
          message: `Amazon returned a bot-check or unrecognised page. Backing off (next poll in ${this.delayMs / 1000}s).`,
          priority: 4,
        })
      }
    } else if (this.backoff && seq > this.blockedSeq) {
      this.backoff = false
      this.blockedNotified = false
      this.delayMs = this.deps.config.pollMs
      await this.send({ title: `${TITLE} Recovered`, message: 'Amazon pages load normally again.', priority: 4 })
    }
  }

  private async attempt(asin: string, state: ProductState, productHtml: string): Promise<void> {
    const t = this.now()
    this.purchaseTimes = this.purchaseTimes.filter((p) => p > t - RATE_WINDOW_MS)
    if (this.purchaseTimes.length >= RATE_MAX) {
      console.warn(`[amazon] rate limited: ${RATE_MAX} purchase attempts in the last 10 minutes, skipping ${asin}`)
      return
    }
    this.purchaseTimes.push(t)
    this.record(t, 'attempt')

    const price = state.kind === 'ok' ? state.price : null
    const quiet = (this.quietUntil.get(asin) ?? 0) > t
    // Not awaited: purchase must start now, not after an ntfy round trip.
    if (!quiet) {
      void this.send({
        title: `${TITLE} PS5 Pro Detected`,
        message: `${asin} buyable at $${price}\n${link(asin)}`,
        priority: 5,
        click: link(asin),
      })
    }

    let outcome: PurchaseOutcome
    this.buying = true
    try {
      outcome = await this.deps.purchase(asin, productHtml)
    } catch (err) {
      outcome = { kind: 'aborted', asin, reason: errMsg(err) }
    } finally {
      this.buying = false
    }

    // Phantom stock: the product page shows Buy Now but checkout says sold out. Such an
    // attempt cannot order, so give its rate-limit slot back (a real restock needs it),
    // and notify only the first one per ASIN in RATE_WINDOW_MS.
    if (outcome.kind === 'aborted' && outcome.reason === SOLD_OUT_AT_CHECKOUT) {
      const i = this.purchaseTimes.lastIndexOf(t)
      if (i !== -1) this.purchaseTimes.splice(i, 1)
      if (quiet) return
      this.quietUntil.set(asin, t + RATE_WINDOW_MS)
    }
    await this.handleOutcome(outcome)
  }

  private async handleOutcome(o: PurchaseOutcome): Promise<void> {
    switch (o.kind) {
      case 'ordered':
        this.lockHeld = true
        this.lockedNotified = true
        await this.send({
          title: `${TITLE} ORDER PLACED`,
          message: `Order ${o.orderId ?? 'id unknown'} for ${o.asin}. Items $${o.summary.itemsSubtotal}, total $${o.summary.orderTotal}.`,
          priority: 5,
        })
        return
      case 'dryRun':
        this.sticky = 'dryRunLatched'
        await this.send({
          title: `${TITLE} Dry Run Reached Checkout`,
          message: `${o.asin}: items $${o.summary.itemsSubtotal}, total $${o.summary.orderTotal}, postal ${o.summary.postalCode}. No order placed.`,
          priority: 4,
        })
        return
      case 'popup':
        await this.send({
          title: `${TITLE} Finish By Hand`,
          message: `Amazon showed a quick-checkout pop-up. Finish the purchase yourself:\n${link(o.asin)}`,
          priority: 5,
          click: link(o.asin),
        })
        return
      case 'uncertain':
        this.lockHeld = true
        this.lockedNotified = true
        await this.send({
          title: `${TITLE} Order Uncertain`,
          message: `${o.asin}: ${o.reason}. check Your Orders; delete ~/.ps5-amazon-purchased to re-arm`,
          priority: 5,
        })
        return
      case 'aborted':
        await this.send({ title: `${TITLE} Attempt Failed`, message: `${o.asin}: ${o.reason}`, priority: 4 })
        return
    }
  }

  private async send(n: Notification): Promise<void> {
    try {
      await this.deps.notify(n)
    } catch (err) {
      console.error(`[amazon] notify failed (${n.title}): ${errMsg(err)}`)
    }
  }

  private record(t: number, kind: EventKind): void {
    this.events.push({ t, kind })
    const cutoff = t - WINDOW_MS
    while (this.events.length > 0 && this.events[0].t < cutoff) this.events.shift()
  }

  summary(now: number): string {
    const recent = this.events.filter((e) => e.t >= now - WINDOW_MS)
    const count = (k: EventKind) => recent.filter((e) => e.kind === k).length
    const held = this.deps.lock.read()
    const lockText = held === null ? 'none' : held.state === 'placed' ? `placed (order ${held.orderId ?? 'unknown'})` : 'pending'
    return [
      `mode: ${this.deps.config.dryRun ? 'DRY RUN' : 'ARMED'}`,
      `status: ${this.status()}`,
      `last check: ${this.lastCheck === null ? 'none yet' : new Date(this.lastCheck).toISOString()}`,
      `checks: ${count('check')}`,
      `blocked: ${count('blocked')}`,
      `errors: ${count('error')}`,
      `purchase attempts: ${count('attempt')}`,
      `lock: ${lockText}`,
    ].join('\n')
  }
}
