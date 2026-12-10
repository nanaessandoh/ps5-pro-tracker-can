import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { readFileSync } from 'node:fs'
import { AmazonWatcher, bankCheckNotification, type WatcherDeps } from '../../src/amazon/watcher.ts'
import type { AmazonConfig } from '../../src/amazon/config.ts'
import type { Lock, LockState } from '../../src/amazon/lock.ts'
import type { PurchaseOutcome } from '../../src/amazon/buyer.ts'
import type { Notification } from '../../src/notify.ts'

const fx = (name: string) => readFileSync(new URL(`./fixtures/${name}`, import.meta.url), 'utf8')
const A1 = 'B0DGYL8TDZ'
const A2 = 'B0FTMY4YZ2'
const BUYABLE_A1 = fx('product-instock.html')
const BUYABLE_A2 = BUYABLE_A1.replaceAll(A1, A2)
const OOS = fx('product-oos-thirdparty.html')
const BLOCKED = fx('product-blocked.html')
const LOGGEDOUT = fx('product-loggedout.html')
const SUMMARY = { itemsSubtotal: 1099.99, orderTotal: 1243.99, postalCode: 'K1A0B1', paymentPresent: true, placeOrderPresent: true, soldOut: false, sellerIds: ['A3DWYIK6Y9EEQB'] }

const baseConfig: AmazonConfig = { asins: [A1, A2], pollMs: 10000, maxItemPrice: 1200, dryRun: false, expectPostal: 'K1A0B1', buyMode: 'browser', parallelChecks: 1, verifyWaitMs: 600000 }

function setup(over: {
  config?: Partial<AmazonConfig>
  pages?: Record<string, string | Error>
  outcome?: PurchaseOutcome | Error
  lock?: LockState | null
  notifyFails?: boolean
} = {}) {
  const pages: Record<string, string | Error> = { [A1]: OOS, [A2]: OOS, ...over.pages }
  let lockState: LockState | null = over.lock ?? null
  const lock: Lock = {
    read: () => lockState,
    writePending: vi.fn(),
    markPlaced: vi.fn(),
  }
  const fetchProduct = vi.fn(async (asin: string) => {
    const p = pages[asin]
    if (p instanceof Error) throw p
    return p
  })
  const purchase = vi.fn(async (asin: string, _html?: string): Promise<PurchaseOutcome> => {
    const o = over.outcome ?? { kind: 'aborted', asin, reason: 'test' }
    if (o instanceof Error) throw o
    if (o.kind === 'ordered' || o.kind === 'uncertain') {
      lockState = { state: o.kind === 'ordered' ? 'placed' : 'pending', at: 'x', asin, orderId: null }
    }
    return o
  })
  const notified: Notification[] = []
  const notify = vi.fn(async (n: Notification) => {
    notified.push(n)
    if (over.notifyFails) throw new Error('ntfy down')
  })
  let t = 1_000_000
  const clock = { advance: (ms: number) => { t += ms } }
  const deps: WatcherDeps = {
    config: { ...baseConfig, ...over.config },
    fetchProduct, purchase, lock, notify,
    now: () => t,
  }
  const w = new AmazonWatcher(deps)
  const titles = () => notified.map((n) => n.title)
  return { w, fetchProduct, purchase, notify, notified, titles, pages, clock, setLock: (s: LockState | null) => { lockState = s } }
}

describe('AmazonWatcher', () => {
  beforeEach(() => {
    vi.spyOn(console, 'warn').mockImplementation(() => {})
    vi.spyOn(console, 'error').mockImplementation(() => {})
  })
  afterEach(() => vi.restoreAllMocks())

  it('busy() is true only while a tick (fetch or purchase) is running', async () => {
    const s = setup({ pages: { [A1]: BUYABLE_A1 } })
    let busyDuringPurchase: boolean | null = null
    s.purchase.mockImplementation(async (asin: string) => {
      busyDuringPurchase = s.w.busy()
      return { kind: 'aborted', asin, reason: 'test' }
    })
    expect(s.w.busy()).toBe(false)
    const tick = s.w.tick()
    expect(s.w.busy()).toBe(true)
    await tick
    expect(busyDuringPurchase).toBe(true)
    expect(s.w.busy()).toBe(false)
  })

  it('out of stock: fetches both ASINs, no purchase', async () => {
    const s = setup()
    await s.w.tick()
    expect(s.fetchProduct).toHaveBeenCalledTimes(2)
    expect(s.purchase).not.toHaveBeenCalled()
    expect(s.notified).toEqual([])
    expect(s.w.status()).toBe('watching')
    expect(s.w.nextDelayMs()).toBe(10000)
  })

  it('buyable: detected notify (p5, link) then purchase once', async () => {
    const s = setup({ pages: { [A1]: BUYABLE_A1 } })
    await s.w.tick()
    expect(s.purchase).toHaveBeenCalledTimes(1)
    expect(s.purchase).toHaveBeenCalledWith(A1, BUYABLE_A1)
    const n = s.notified[0]
    expect(n.title).toBe('🛒 Amazon Auto-Buy PS5 Pro Detected')
    expect(n.priority).toBe(5)
    expect(n.click).toBe(`https://www.amazon.ca/dp/${A1}`)
    expect(n.message).toContain('1099.99')
    expect(n.message).toContain(`https://www.amazon.ca/dp/${A1}`)
  })

  it('both ASINs buyable in same tick: one purchase, first in config order', async () => {
    const s = setup({ pages: { [A1]: BUYABLE_A1, [A2]: BUYABLE_A2 } })
    await s.w.tick()
    expect(s.purchase).toHaveBeenCalledTimes(1)
    expect(s.purchase).toHaveBeenCalledWith(A1, BUYABLE_A1)
  })

  it('config order wins over fetch order', async () => {
    const s = setup({ config: { asins: [A2, A1] }, pages: { [A1]: BUYABLE_A1, [A2]: BUYABLE_A2 } })
    await s.w.tick()
    expect(s.purchase).toHaveBeenCalledWith(A2, BUYABLE_A2)
  })

  // Phantom stock (2026-12-04): the product page shows Buy Now but checkout says
  // sold out. Those attempts cannot order, so they must not use up the 3-per-10-min
  // budget a real restock needs.
  describe('sold out at checkout', () => {
    const soldOut = (asin: string) => ({ kind: 'aborted' as const, asin, reason: 'sold out at checkout' })

    it('does not count toward the rate limit', async () => {
      const s = setup({ pages: { [A1]: BUYABLE_A1 }, outcome: soldOut(A1) })
      for (let i = 0; i < 6; i++) {
        await s.w.tick()
        s.clock.advance(10_000)
      }
      expect(s.purchase).toHaveBeenCalledTimes(6)
      expect(vi.mocked(console.warn).mock.calls.filter((c) => String(c[0]).includes('rate limited'))).toHaveLength(0)
    })

    it('other failures still count: rate limited after 3', async () => {
      const s = setup({ pages: { [A1]: BUYABLE_A1 }, outcome: { kind: 'aborted', asin: A1, reason: 'no place order button' } })
      for (let i = 0; i < 5; i++) {
        await s.w.tick()
        s.clock.advance(10_000)
      }
      expect(s.purchase).toHaveBeenCalledTimes(3)
    })

    it('notifies the first sold-out attempt, then stays quiet for that ASIN for 10 minutes', async () => {
      const s = setup({ pages: { [A1]: BUYABLE_A1 }, outcome: soldOut(A1) })
      await s.w.tick()
      expect(s.titles()).toEqual(['🛒 Amazon Auto-Buy PS5 Pro Detected', '🛒 Amazon Auto-Buy Attempt Failed'])
      for (let i = 0; i < 5; i++) {
        s.clock.advance(10_000)
        await s.w.tick()
      }
      expect(s.purchase).toHaveBeenCalledTimes(6)
      expect(s.titles()).toHaveLength(2)

      s.clock.advance(10 * 60_000)
      await s.w.tick()
      expect(s.titles()).toHaveLength(4)
    })

    it('an order during the quiet period is still notified', async () => {
      const s = setup({ pages: { [A1]: BUYABLE_A1 }, outcome: soldOut(A1) })
      await s.w.tick()
      s.purchase.mockImplementation(async (asin: string) => {
        s.setLock({ state: 'placed', at: 'x', asin, orderId: '702-1234567-1234567' })
        return { kind: 'ordered', asin, orderId: '702-1234567-1234567', summary: SUMMARY }
      })
      s.clock.advance(10_000)
      await s.w.tick()
      expect(s.titles()).toContain('🛒 Amazon Auto-Buy ORDER PLACED')
    })
  })

  it('max 3 purchases per 10 min, one rate-limit warn per tick', async () => {
    const warn = vi.mocked(console.warn)
    const s = setup({ pages: { [A1]: BUYABLE_A1 } })
    for (let i = 0; i < 4; i++) {
      await s.w.tick()
      s.clock.advance(60_000)
    }
    expect(s.purchase).toHaveBeenCalledTimes(3)
    expect(s.titles().filter((t) => t.includes('Detected'))).toHaveLength(3)
    expect(warn.mock.calls.filter((c) => String(c[0]).includes('rate limited'))).toHaveLength(1)
    // window rolls: 10 min after first call, a slot frees
    s.clock.advance(6 * 60_000)
    await s.w.tick()
    expect(s.purchase).toHaveBeenCalledTimes(4)
  })

  // With AMAZON_POLL_MS=0, doubling 0 stays 0: a block must still back off.
  it('blocked with poll 0: backoff starts at 10s, doubles to the cap, and resets to 0 when clean', async () => {
    const s = setup({ config: { pollMs: 0 }, pages: { [A1]: BLOCKED } })
    expect(s.w.nextDelayMs()).toBe(0)
    const delays: number[] = []
    for (let i = 0; i < 7; i++) {
      await s.w.tick()
      delays.push(s.w.nextDelayMs())
    }
    expect(delays).toEqual([10000, 20000, 40000, 80000, 160000, 300000, 300000])
    s.pages[A1] = OOS
    await s.w.tick()
    expect(s.w.nextDelayMs()).toBe(0)
  })

  it('blocked: backoff doubles to 300000 cap, one notify; clean tick resets and notifies recovered', async () => {
    const s = setup({ pages: { [A1]: BLOCKED } })
    const delays: number[] = []
    for (let i = 0; i < 7; i++) {
      await s.w.tick()
      delays.push(s.w.nextDelayMs())
    }
    expect(delays).toEqual([20000, 40000, 80000, 160000, 300000, 300000, 300000])
    expect(s.w.status()).toBe('backoff')
    expect(s.titles()).toEqual(['🛒 Amazon Auto-Buy Blocked'])
    expect(s.notified[0].priority).toBe(4)

    s.pages[A1] = OOS
    await s.w.tick()
    expect(s.w.nextDelayMs()).toBe(10000)
    expect(s.w.status()).toBe('watching')
    expect(s.titles()).toEqual(['🛒 Amazon Auto-Buy Blocked', '🛒 Amazon Auto-Buy Recovered'])
    expect(s.notified[1].priority).toBe(4)

    await s.w.tick()
    expect(s.titles()).toHaveLength(2)
  })

  it('a new block episode notifies again', async () => {
    const s = setup({ pages: { [A1]: BLOCKED } })
    await s.w.tick()
    s.pages[A1] = OOS
    await s.w.tick()
    s.pages[A1] = BLOCKED
    await s.w.tick()
    expect(s.titles().filter((t) => t.endsWith('Blocked'))).toHaveLength(2)
  })

  it('logged out: one notify, never purchases afterwards even if buyable', async () => {
    const s = setup({ pages: { [A1]: LOGGEDOUT, [A2]: BUYABLE_A2 } })
    await s.w.tick()
    expect(s.w.status()).toBe('loggedOut')
    s.pages[A1] = BUYABLE_A1
    await s.w.tick()
    await s.w.tick()
    expect(s.purchase).not.toHaveBeenCalled()
    expect(s.fetchProduct).toHaveBeenCalledTimes(6)
    expect(s.notified).toHaveLength(1)
    expect(s.notified[0].title).toBe('🛒 Amazon Auto-Buy Logged Out')
    expect(s.notified[0].priority).toBe(4)
    expect(s.notified[0].message).toBe('Amazon session signed out. Run `npm run amazon:login`, sign in, then restart.')
  })

  it('pending lock at start: no fetch, no purchase, one locked notify', async () => {
    const s = setup({ lock: { state: 'pending', at: 't', asin: A1, orderId: null }, pages: { [A1]: BUYABLE_A1 } })
    await s.w.tick()
    await s.w.tick()
    expect(s.w.status()).toBe('locked')
    expect(s.fetchProduct).not.toHaveBeenCalled()
    expect(s.purchase).not.toHaveBeenCalled()
    expect(s.notified).toHaveLength(1)
    expect(s.notified[0].title).toBe('🛒 Amazon Auto-Buy Locked')
    expect(s.notified[0].priority).toBe(4)
    expect(s.notified[0].message).toContain('pending')
  })

  it('locked message includes order id when placed', async () => {
    const s = setup({ lock: { state: 'placed', at: 't', asin: A1, orderId: '123-456' } })
    await s.w.tick()
    expect(s.notified[0].message).toContain('123-456')
  })

  it('deleting the lock re-arms a locked watcher', async () => {
    const s = setup({ lock: { state: 'pending', at: 't', asin: A1, orderId: null }, pages: { [A1]: BUYABLE_A1 } })
    await s.w.tick()
    s.setLock(null)
    await s.w.tick()
    expect(s.w.status()).toBe('watching')
    expect(s.purchase).toHaveBeenCalledTimes(1)
  })

  it('ordered: locked, later ticks do nothing, ORDER PLACED p5', async () => {
    const s = setup({
      pages: { [A1]: BUYABLE_A1 },
      outcome: { kind: 'ordered', asin: A1, orderId: '111-222', summary: SUMMARY },
    })
    await s.w.tick()
    expect(s.w.status()).toBe('locked')
    const placed = s.notified.find((n) => n.title === '🛒 Amazon Auto-Buy ORDER PLACED')!
    expect(placed.priority).toBe(5)
    expect(placed.message).toContain('111-222')
    expect(placed.message).toContain('1099.99')
    expect(placed.message).toContain('1243.99')
    s.fetchProduct.mockClear()
    await s.w.tick()
    await s.w.tick()
    expect(s.fetchProduct).not.toHaveBeenCalled()
    expect(s.purchase).toHaveBeenCalledTimes(1)
  })

  it('dryRun outcome: latched, no further purchase calls, still fetches', async () => {
    const s = setup({
      config: { dryRun: true },
      pages: { [A1]: BUYABLE_A1 },
      outcome: { kind: 'dryRun', asin: A1, summary: SUMMARY },
    })
    await s.w.tick()
    expect(s.w.status()).toBe('dryRunLatched')
    const n = s.notified.find((x) => x.title === '🛒 Amazon Auto-Buy Dry Run Reached Checkout')!
    expect(n.priority).toBe(4)
    await s.w.tick()
    expect(s.purchase).toHaveBeenCalledTimes(1)
    expect(s.fetchProduct).toHaveBeenCalledTimes(4)
  })

  it('uncertain: locked, p5, tells how to re-arm', async () => {
    const s = setup({
      pages: { [A1]: BUYABLE_A1 },
      outcome: { kind: 'uncertain', asin: A1, reason: 'no confirmation' },
    })
    await s.w.tick()
    expect(s.w.status()).toBe('locked')
    const n = s.notified.find((x) => x.title === '🛒 Amazon Auto-Buy Order Uncertain')!
    expect(n.priority).toBe(5)
    expect(n.message).toContain('check Your Orders; delete ~/.ps5-amazon-purchased to re-arm')
  })

  it('popup: Finish By Hand p5 with link, keeps watching', async () => {
    const s = setup({ pages: { [A1]: BUYABLE_A1 }, outcome: { kind: 'popup', asin: A1 } })
    await s.w.tick()
    const n = s.notified.find((x) => x.title === '🛒 Amazon Auto-Buy Finish By Hand')!
    expect(n.priority).toBe(5)
    expect(n.click).toBe(`https://www.amazon.ca/dp/${A1}`)
    expect(s.w.status()).toBe('watching')
  })

  it('aborted: Attempt Failed p4 with reason', async () => {
    const s = setup({ pages: { [A1]: BUYABLE_A1 }, outcome: { kind: 'aborted', asin: A1, reason: 'postal mismatch' } })
    await s.w.tick()
    const n = s.notified.find((x) => x.title === '🛒 Amazon Auto-Buy Attempt Failed')!
    expect(n.priority).toBe(4)
    expect(n.message).toContain('postal mismatch')
    expect(s.w.status()).toBe('watching')
  })

  it('purchase throwing is treated as aborted; tick does not throw', async () => {
    const s = setup({ pages: { [A1]: BUYABLE_A1 }, outcome: new Error('browser died') })
    await expect(s.w.tick()).resolves.toEqual({ ok: true })
    const n = s.notified.find((x) => x.title === '🛒 Amazon Auto-Buy Attempt Failed')!
    expect(n.message).toContain('browser died')
  })

  it('fetch rejection counts as error, tick continues with other ASIN', async () => {
    const s = setup({ pages: { [A1]: new Error('timeout'), [A2]: BUYABLE_A2 } })
    await s.w.tick()
    expect(s.purchase).toHaveBeenCalledWith(A2, BUYABLE_A2)
    expect(s.w.summary(1_000_000)).toContain('errors: 1')
  })

  describe('every fetch failing', () => {
    const down = () => ({ [A1]: new Error('Target page, context or browser has been closed'), [A2]: new Error('closed') })
    const FAILING = '🛒 Amazon Auto-Buy Fetch Failing'

    it('tick reports ok:false and does not count as a check', async () => {
      const s = setup({ pages: down() })
      expect(await s.w.tick()).toEqual({ ok: false })
      expect(s.w.summary(1_000_000)).toContain('last check: none yet')
    })

    it('partial failure and lock-held ticks are ok', async () => {
      const s = setup({ pages: { [A1]: new Error('timeout') } })
      expect(await s.w.tick()).toEqual({ ok: true })
      s.setLock({ state: 'pending', at: 't', asin: A1, orderId: null })
      expect(await s.w.tick()).toEqual({ ok: true })
    })

    it('does not reset backoff or send Recovered', async () => {
      const s = setup({ pages: { [A1]: BLOCKED } })
      await s.w.tick()
      const delay = s.w.nextDelayMs()
      Object.assign(s.pages, down())
      await s.w.tick()
      expect(s.w.status()).toBe('backoff')
      expect(s.w.nextDelayMs()).toBe(delay)
      expect(s.titles()).not.toContain('🛒 Amazon Auto-Buy Recovered')
    })

    it('notifies once (p4) after 3 failing ticks in a row; any success resets the episode', async () => {
      const s = setup({ pages: down() })
      await s.w.tick()
      await s.w.tick()
      expect(s.titles()).not.toContain(FAILING)
      await s.w.tick()
      await s.w.tick()
      expect(s.titles().filter((t) => t === FAILING)).toHaveLength(1)
      expect(s.notified.find((n) => n.title === FAILING)!.priority).toBe(4)

      s.pages[A1] = OOS
      expect(await s.w.tick()).toEqual({ ok: true })
      Object.assign(s.pages, down())
      await s.w.tick()
      await s.w.tick()
      expect(s.titles().filter((t) => t === FAILING)).toHaveLength(1)
      await s.w.tick()
      expect(s.titles().filter((t) => t === FAILING)).toHaveLength(2)
    })
  })

  it('fetch-failing alert and logs never include the Playwright call log (cookies)', async () => {
    const leak = () => new Error('apiRequestContext.get: Timeout 8000ms exceeded.\nCall log:\n  - cookie: session-token=SECRET')
    const s = setup({ pages: { [A1]: leak(), [A2]: leak() } })
    await s.w.tick(); await s.w.tick(); await s.w.tick()
    const n = s.notified.find((x) => x.title === '🛒 Amazon Auto-Buy Fetch Failing')!
    expect(n.message).toContain('Timeout 8000ms exceeded.')
    expect(n.message).not.toContain('SECRET')
    const logged = vi.mocked(console.warn).mock.calls.flat().join(' ')
    expect(logged).not.toContain('SECRET')
  })

  it('purchase error reason drops the call log', async () => {
    const s = setup({ pages: { [A1]: BUYABLE_A1 }, outcome: new Error('page.click: Timeout\nCall log:\n  - cookie: x=SECRET') })
    await s.w.tick()
    const n = s.notified.find((x) => x.title === '🛒 Amazon Auto-Buy Attempt Failed')!
    expect(n.message).toContain('page.click: Timeout')
    expect(n.message).not.toContain('SECRET')
  })

  it('logs one line per tick with each fetch duration and result', async () => {
    const log = vi.spyOn(console, 'log').mockImplementation(() => {})
    const s = setup({ pages: { [A2]: new Error('timeout') } })
    s.fetchProduct.mockImplementation(async (asin: string) => {
      if (asin === A1) s.clock.advance(532)
      if (asin === A2) throw new Error('timeout')
      return OOS
    })
    await s.w.tick()
    const lines = log.mock.calls.map((c) => c.join(' ')).filter((l) => l.includes('[amazon] fetch'))
    expect(lines).toHaveLength(1)
    expect(lines[0]).toContain(`${A1} 532ms 0KB ok`)
    expect(lines[0]).toMatch(new RegExp(`${A2} \\d+ms failed`))
  })

  it('notify rejection does not throw from tick', async () => {
    const s = setup({
      pages: { [A1]: BUYABLE_A1 },
      outcome: { kind: 'ordered', asin: A1, orderId: '1', summary: SUMMARY },
      notifyFails: true,
    })
    await expect(s.w.tick()).resolves.toEqual({ ok: true })
    expect(s.w.status()).toBe('locked')
  })

  it('dryRunLatched survives lock appearing then being deleted', async () => {
    const s = setup({ config: { dryRun: true }, pages: { [A1]: BUYABLE_A1 }, outcome: { kind: 'dryRun', asin: A1, summary: SUMMARY } })
    await s.w.tick()
    s.setLock({ state: 'pending', at: 't', asin: A1, orderId: null })
    await s.w.tick()
    expect(s.w.status()).toBe('locked')
    s.setLock(null)
    await s.w.tick()
    expect(s.w.status()).toBe('dryRunLatched')
    expect(s.purchase).toHaveBeenCalledTimes(1)
  })

  it('loggedOut survives lock appearing then being deleted', async () => {
    const s = setup({ pages: { [A1]: LOGGEDOUT, [A2]: BUYABLE_A2 } })
    await s.w.tick()
    s.setLock({ state: 'pending', at: 't', asin: A1, orderId: null })
    await s.w.tick()
    s.setLock(null)
    await s.w.tick()
    expect(s.w.status()).toBe('loggedOut')
    expect(s.purchase).not.toHaveBeenCalled()
  })

  it('purchase starts even if the Detected notify never resolves', async () => {
    const s = setup({ pages: { [A1]: BUYABLE_A1 } })
    s.notify.mockImplementationOnce(() => new Promise<void>(() => {}))
    await s.w.tick()
    expect(s.notify.mock.calls[0][0].title).toContain('Detected')
    expect(s.purchase).toHaveBeenCalledTimes(1)
    expect(s.notify.mock.invocationCallOrder[0]).toBeLessThan(s.purchase.mock.invocationCallOrder[0])
  })

  it('overlapping tick is skipped', async () => {
    const s = setup()
    let release!: (v: string) => void
    s.fetchProduct.mockImplementationOnce(() => new Promise<string>((r) => { release = r }))
    const first = s.w.tick()
    await s.w.tick()
    expect(s.fetchProduct).toHaveBeenCalledTimes(2) // only first tick's two fetches
    release(OOS)
    await first
  })

  it('summary: 24h window, mode, status, counts, lock state', async () => {
    const s = setup({ config: { dryRun: true }, pages: { [A1]: BLOCKED } })
    expect(s.w.summary(1_000_000)).toContain('last check: none yet')
    await s.w.tick()
    const text = s.w.summary(1_000_000)
    expect(text).toContain('DRY RUN')
    expect(text).toContain('status: backoff')
    expect(text).toContain('checks: 2')
    expect(text).toContain('blocked: 1')
    expect(text).toContain('errors: 0')
    expect(text).toContain('purchase attempts: 0')
    expect(text).toContain('lock: none')
    expect(text).toContain(new Date(1_000_000).toISOString())
    // everything older than 24h is pruned
    const later = s.w.summary(1_000_000 + 24 * 3600_000 + 1)
    expect(later).toContain('checks: 0')
    expect(later).toContain('blocked: 0')
  })

  it('summary shows armed mode, attempts and placed lock', async () => {
    const s = setup({
      pages: { [A1]: BUYABLE_A1 },
      outcome: { kind: 'ordered', asin: A1, orderId: '9-9', summary: SUMMARY },
    })
    await s.w.tick()
    const text = s.w.summary(1_000_000)
    expect(text).toContain('ARMED')
    expect(text).toContain('purchase attempts: 1')
    expect(text).toContain('status: locked')
  })

  it('purchasing() is true only while a purchase runs, not during checks', async () => {
    const s = setup({ config: { asins: [A1] }, pages: { [A1]: BUYABLE_A1 } })
    let release!: (html: string) => void
    s.fetchProduct.mockImplementationOnce(() => new Promise<string>((r) => { release = r }))
    let during: boolean | null = null
    s.purchase.mockImplementation(async (asin: string) => {
      during = s.w.purchasing()
      return { kind: 'aborted', asin, reason: 'test' }
    })
    const tick = s.w.tick()
    expect(s.w.busy()).toBe(true)
    expect(s.w.purchasing()).toBe(false)
    release(BUYABLE_A1)
    await tick
    expect(during).toBe(true)
    expect(s.w.purchasing()).toBe(false)
  })

  describe('stop()', () => {
    it('later ticks do not fetch', async () => {
      const s = setup()
      s.w.stop()
      await expect(s.w.tick()).resolves.toEqual({ ok: true })
      expect(s.fetchProduct).not.toHaveBeenCalled()
    })

    it('a check in flight when stopped never starts a purchase', async () => {
      const s = setup({ config: { asins: [A1] } })
      let release!: (html: string) => void
      s.fetchProduct.mockImplementationOnce(() => new Promise<string>((r) => { release = r }))
      const tick = s.w.tick()
      s.w.stop()
      release(BUYABLE_A1)
      await tick
      expect(s.purchase).not.toHaveBeenCalled()
    })
  })

  describe('parallel checks', () => {
    // Fetches that resolve only when the test says so.
    function manual(s: ReturnType<typeof setup>) {
      const pending: ((html: string) => void)[] = []
      s.fetchProduct.mockImplementation(() => new Promise<string>((r) => { pending.push(r) }))
      return pending
    }

    it('two ticks in flight that both see stock start one purchase', async () => {
      const s = setup({ config: { asins: [A1], parallelChecks: 2 } })
      const pending = manual(s)
      const t1 = s.w.tick()
      const t2 = s.w.tick()
      expect(pending).toHaveLength(2)
      pending[0](BUYABLE_A1)
      pending[1](BUYABLE_A1)
      await Promise.all([t1, t2])
      expect(s.purchase).toHaveBeenCalledTimes(1)
    })

    it('a third tick with parallelChecks 2 does not fetch', async () => {
      const s = setup({ config: { asins: [A1], parallelChecks: 2 } })
      const pending = manual(s)
      const t1 = s.w.tick()
      const t2 = s.w.tick()
      await expect(s.w.tick()).resolves.toEqual({ ok: true })
      expect(s.fetchProduct).toHaveBeenCalledTimes(2)
      pending.forEach((r) => r(OOS))
      await Promise.all([t1, t2])
    })

    it('ticks during a purchase do not fetch', async () => {
      const s = setup({ config: { asins: [A1], parallelChecks: 2 }, pages: { [A1]: BUYABLE_A1 } })
      let finish!: (o: PurchaseOutcome) => void
      s.purchase.mockImplementationOnce(() => new Promise<PurchaseOutcome>((r) => { finish = r }))
      const buying = s.w.tick()
      await vi.waitFor(() => expect(s.purchase).toHaveBeenCalledTimes(1))
      expect(s.w.busy()).toBe(true)
      await expect(s.w.tick()).resolves.toEqual({ ok: true })
      expect(s.fetchProduct).toHaveBeenCalledTimes(1)
      finish({ kind: 'aborted', asin: A1, reason: 'test' })
      await buying
      expect(s.w.busy()).toBe(false)
    })

    it('a check that finishes after an order starts no purchase and sends no Attempt Failed', async () => {
      const s = setup({
        config: { asins: [A1], parallelChecks: 2 },
        outcome: { kind: 'ordered', asin: A1, orderId: '1', summary: SUMMARY },
      })
      const pending = manual(s)
      const first = s.w.tick()
      const late = s.w.tick()
      pending[0](BUYABLE_A1)
      await first
      pending[1](BUYABLE_A1)
      await late
      expect(s.purchase).toHaveBeenCalledTimes(1)
      expect(s.titles()).not.toContain('🛒 Amazon Auto-Buy Attempt Failed')
    })

    it('a clean result from a check started before the block does not end backoff', async () => {
      const s = setup({ config: { asins: [A1], parallelChecks: 2 } })
      const pending = manual(s)
      const older = s.w.tick()
      const newer = s.w.tick()
      pending[1](BLOCKED)
      await newer
      expect(s.w.status()).toBe('backoff')
      pending[0](OOS)
      await older
      expect(s.w.status()).toBe('backoff')
      expect(s.titles()).not.toContain('🛒 Amazon Auto-Buy Recovered')
    })

    it('a check started after the block still ends backoff', async () => {
      const s = setup({ config: { asins: [A1], parallelChecks: 2 }, pages: { [A1]: BLOCKED } })
      await s.w.tick()
      s.pages[A1] = OOS
      await s.w.tick()
      expect(s.w.status()).toBe('watching')
      expect(s.titles()).toContain('🛒 Amazon Auto-Buy Recovered')
    })

    it('nextDelayMs is max(pollMs, average check time / parallelChecks)', async () => {
      const s = setup({ config: { asins: [A1], pollMs: 0, parallelChecks: 2 } })
      expect(s.w.nextDelayMs()).toBe(0)
      s.fetchProduct.mockImplementation(async () => { s.clock.advance(600); return OOS })
      await s.w.tick()
      expect(s.w.nextDelayMs()).toBe(300)

      const slow = setup({ config: { asins: [A1], pollMs: 10000, parallelChecks: 2 } })
      slow.fetchProduct.mockImplementation(async () => { slow.clock.advance(600); return OOS })
      await slow.w.tick()
      expect(slow.w.nextDelayMs()).toBe(10000)
    })
  })
})

describe('bankCheckNotification', () => {
  it('asks for the bank PIN at priority 5', () => {
    expect(bankCheckNotification('B0FTMY4YZ2')).toEqual({
      title: '🛒 Amazon Auto-Buy Enter Bank PIN',
      message: 'Amazon is verifying the payment for B0FTMY4YZ2 with your bank. Enter the PIN from your banking app in the Chrome window on the Mac.',
      priority: 5,
      click: 'https://www.amazon.ca/gp/css/order-history',
    })
  })
})
