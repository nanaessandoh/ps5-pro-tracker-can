import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { readFileSync } from 'node:fs'
import { attemptPurchase, type CheckoutDriver, type BuyNowResult, type AfterPlaceOrder } from '../../src/amazon/buyer.ts'
import type { AmazonConfig } from '../../src/amazon/config.ts'
import { buyNowForm, placeOrderForm, type FormRequest } from '../../src/amazon/forms.ts'
import type { Lock, LockState } from '../../src/amazon/lock.ts'

const fx = (name: string) => readFileSync(new URL(`./fixtures/${name}`, import.meta.url), 'utf8')
const ASIN = 'B0DGYL8TDZ'
const PRODUCT = fx('product-instock.html')
const CONFIRM = fx('confirmation.html')
const CONFIRM_URL = 'https://www.amazon.ca/gp/buy/thankyou/handlers/display.html'
const CHECKOUT_URL = 'https://www.amazon.ca/checkout/p/p-1/spc'

// checkout.html is $91.28 subtotal; swap in the live product price.
const checkout = (subtotal = '$1,099.99', postal = 'K1A 0B1') =>
  fx('checkout.html').replace('$91.28', subtotal).replace('K1A 0B1', postal)
const CHECKOUT = checkout()

const baseConfig: AmazonConfig = { asins: [ASIN], pollMs: 10000, maxItemPrice: 1200, dryRun: false, expectPostal: 'K1A0B1', buyMode: 'browser', parallelChecks: 1, verifyWaitMs: 600000 }

function setup(over: {
  config?: Partial<AmazonConfig>
  asin?: string
  // HTML of the check that found stock (passed to attemptPurchase).
  productHtml?: string
  product?: string
  buyNow?: BuyNowResult
  // Direct mode: what Amazon answers to the Node Buy Now POST.
  buyNowPage?: { html: string; url: string }
  checkoutHtml?: string
  lockState?: LockState | null
  url?: string
} = {}) {
  const driver = {
    openProduct: vi.fn(async () => over.product ?? PRODUCT),
    clickBuyNow: vi.fn(async () => over.buyNow ?? ('checkout' as BuyNowResult)),
    submitBuyNow: vi.fn(async (_form: FormRequest, _asin: string) => over.buyNow ?? ('checkout' as BuyNowResult)),
    requestBuyNow: vi.fn(async (_form: FormRequest, _asin: string) => over.buyNowPage ?? { html: fx('checkout-http.html'), url: CHECKOUT_URL }),
    requestPlaceOrder: vi.fn(async (_form: FormRequest, _referer: string) => ({ html: CONFIRM, url: CONFIRM_URL })),
    showInBrowser: vi.fn(async (_url: string) => {}),
    checkoutHtml: vi.fn(async () => over.checkoutHtml ?? CHECKOUT),
    currentUrl: vi.fn(() => over.url ?? CHECKOUT_URL),
    clickPlaceOrder: vi.fn(async () => {}),
    waitAfterPlaceOrder: vi.fn(async (_t: number): Promise<AfterPlaceOrder> => ({ kind: 'confirmed', html: CONFIRM, url: CONFIRM_URL })),
    waitForConfirmation: vi.fn(async (_t: number) => ({ html: CONFIRM, url: CONFIRM_URL }) as { html: string; url: string } | null),
    saveEvidence: vi.fn(async (_label: string, _html?: string): Promise<string | null> => '/ev/attempt.html'),
  }
  const lock = {
    read: vi.fn(() => over.lockState ?? null),
    writePending: vi.fn((_asin: string) => {}),
    markPlaced: vi.fn((_id: string | null) => {}),
  }
  const config = { ...baseConfig, ...over.config }
  const onBankCheck = vi.fn((_asin: string) => {})
  const run = () =>
    attemptPurchase(over.asin ?? ASIN, over.productHtml ?? PRODUCT, { driver: driver as CheckoutDriver, config, lock: lock as Lock, onBankCheck })
  return { driver, lock, run, onBankCheck }
}

describe('attemptPurchase', () => {
  beforeEach(() => {
    vi.spyOn(console, 'error').mockImplementation(() => {})
    vi.spyOn(console, 'log').mockImplementation(() => {})
  })
  afterEach(() => { vi.restoreAllMocks() })

  it('sold out at checkout -> aborted with a clear reason, never clicks Place order', async () => {
    const { driver, lock, run } = setup({ checkoutHtml: fx('checkout-soldout.html') })
    expect(await run()).toMatchObject({ kind: 'aborted', reason: 'sold out at checkout' })
    expect(driver.clickPlaceOrder).not.toHaveBeenCalled()
    expect(lock.writePending).not.toHaveBeenCalled()
  })

  it('"Items Out of Stock" page after Buy Now -> sold out at checkout, no lock', async () => {
    const { lock, run } = setup({ checkoutHtml: fx('checkout-portal-oos.html'), url: 'https://www.amazon.ca/gp/buy/itemselect/handlers/display.html' })
    expect(await run()).toMatchObject({ kind: 'aborted', reason: 'sold out at checkout' })
    expect(lock.writePending).not.toHaveBeenCalled()
  })

  // 2026-12-04 false lock: Buy Now reported 'checkout' but the page was still the
  // product page, whose session id looks like an order number.
  it('product page after Buy Now is not a possible order (session id is not an order id)', async () => {
    const { driver, lock, run } = setup({ checkoutHtml: fx('product-session-ids.html'), url: 'https://www.amazon.ca/dp/B0FRGMYJMG' })
    const out = await run()
    expect(out.kind).toBe('aborted')
    expect(lock.writePending).not.toHaveBeenCalled()
    expect(driver.clickPlaceOrder).not.toHaveBeenCalled()
  })

  describe('evidence and timings', () => {
    const logLine = () => vi.mocked(console.log).mock.calls.map(c => String(c[0])).find(l => l.includes('attempt')) ?? ''

    it('failed attempt: saves evidence named after the reason and logs a timed line', async () => {
      const { driver, run } = setup({ checkoutHtml: fx('checkout-no-placeorder.html') })
      const out = await run()
      expect(out).toMatchObject({ kind: 'aborted', reason: 'no place order button' })
      expect(driver.saveEvidence).toHaveBeenCalledWith('no place order button')
      expect(logLine()).toMatch(/^\[amazon\] \d{4}-\d{2}-\d{2}T.*Z attempt B0DGYL8TDZ \(browser\): aborted — no place order button/)
      expect(logLine()).toMatch(/product \d+ms, buyNow \d+ms, checkout \d+ms/)
      expect(logLine()).toContain('evidence /ev/attempt.html')
    })

    it('ordered: logs the timed line but saves no evidence', async () => {
      const { driver, run } = setup()
      expect((await run()).kind).toBe('ordered')
      expect(driver.saveEvidence).not.toHaveBeenCalled()
      expect(logLine()).toContain('attempt B0DGYL8TDZ (browser): ordered')
    })

    it('dry run and locked: no evidence', async () => {
      const a = setup({ config: { dryRun: true } })
      await a.run()
      expect(a.driver.saveEvidence).not.toHaveBeenCalled()
      const b = setup({ lockState: { state: 'placed', at: 'x', asin: ASIN, orderId: null } })
      await b.run()
      expect(b.driver.saveEvidence).not.toHaveBeenCalled()
    })

    it('popup and uncertain outcomes save evidence too', async () => {
      const a = setup({ buyNow: 'popup' })
      await a.run()
      expect(a.driver.saveEvidence).toHaveBeenCalledWith('popup')
      const b = setup()
      b.driver.waitAfterPlaceOrder.mockResolvedValue({ kind: 'timeout' })
      await b.run()
      expect(b.driver.saveEvidence).toHaveBeenCalledWith('no confirmation after Place order')
    })

    it('a failing saveEvidence does not change the outcome', async () => {
      const { driver, run } = setup({ checkoutHtml: fx('checkout-no-placeorder.html') })
      driver.saveEvidence.mockRejectedValue(new Error('disk full'))
      expect(await run()).toMatchObject({ kind: 'aborted', reason: 'no place order button' })
    })
  })

  it('dry run reaches checkout and never clicks place order', async () => {
    const { driver, lock, run } = setup({ config: { dryRun: true } })
    const out = await run()
    expect(out.kind).toBe('dryRun')
    expect(driver.clickBuyNow).toHaveBeenCalledTimes(1)
    expect(driver.clickPlaceOrder).not.toHaveBeenCalled()
    expect(lock.writePending).not.toHaveBeenCalled()
  })

  it('dry run still enforces postal when set', async () => {
    const { driver, run } = setup({ config: { dryRun: true }, checkoutHtml: checkout('$1,099.99', 'M5V 3L9') })
    const out = await run()
    expect(out).toMatchObject({ kind: 'aborted' })
    expect((out as { reason: string }).reason).toMatch(/postal/)
    expect(driver.clickPlaceOrder).not.toHaveBeenCalled()
  })

  it('dry run skips postal check when expectPostal is null', async () => {
    const { run } = setup({ config: { dryRun: true, expectPostal: null }, checkoutHtml: checkout('$1,099.99', 'M5V 3L9') })
    expect((await run()).kind).toBe('dryRun')
  })

  it('armed: writes pending before clicking, then placed', async () => {
    const { driver, lock, run } = setup()
    const out = await run()
    expect(out).toMatchObject({ kind: 'ordered', asin: ASIN, orderId: '702-1234567-1234567' })
    expect(lock.writePending).toHaveBeenCalledWith(ASIN)
    expect(lock.writePending.mock.invocationCallOrder[0]).toBeLessThan(driver.clickPlaceOrder.mock.invocationCallOrder[0])
    expect(driver.clickPlaceOrder).toHaveBeenCalledTimes(1)
    expect(driver.waitAfterPlaceOrder).toHaveBeenCalledWith(30000)
    expect(driver.waitForConfirmation).not.toHaveBeenCalled()
    expect(lock.markPlaced).toHaveBeenCalledWith('702-1234567-1234567')
  })

  it('armed: no confirmation -> uncertain, lock stays pending', async () => {
    const { driver, lock, run } = setup()
    driver.waitAfterPlaceOrder.mockResolvedValue({ kind: 'timeout' })
    expect(await run()).toMatchObject({ kind: 'uncertain', asin: ASIN, reason: 'no confirmation after Place order' })
    expect(lock.markPlaced).not.toHaveBeenCalled()
  })

  it('armed: non-placed confirmation page -> uncertain', async () => {
    const { driver, lock, run } = setup()
    driver.waitAfterPlaceOrder.mockResolvedValue({ kind: 'confirmed', html: CHECKOUT, url: 'https://www.amazon.ca/checkout/p/p-1/spc' })
    expect(await run()).toMatchObject({ kind: 'uncertain' })
    expect(lock.markPlaced).not.toHaveBeenCalled()
  })

  it('armed: clickPlaceOrder throws -> uncertain, clicked once, no wait', async () => {
    const { driver, lock, run } = setup()
    driver.clickPlaceOrder.mockRejectedValue(new Error('boom'))
    expect(await run()).toMatchObject({ kind: 'uncertain' })
    expect(driver.clickPlaceOrder).toHaveBeenCalledTimes(1)
    expect(lock.markPlaced).not.toHaveBeenCalled()
  })

  it('armed: waitAfterPlaceOrder throws -> uncertain', async () => {
    const { driver, lock, run } = setup()
    driver.waitAfterPlaceOrder.mockRejectedValue(new Error('nav'))
    expect(await run()).toMatchObject({ kind: 'uncertain' })
    expect(driver.clickPlaceOrder).toHaveBeenCalledTimes(1)
    expect(lock.markPlaced).not.toHaveBeenCalled()
  })

  it('writePending throws -> aborted naming the lock, no click', async () => {
    const { driver, lock, run } = setup()
    lock.writePending.mockImplementation(() => { throw new Error('EEXIST') })
    const out = await run()
    expect(out.kind).toBe('aborted')
    expect((out as { reason: string }).reason).toMatch(/lock/)
    expect(driver.clickPlaceOrder).not.toHaveBeenCalled()
  })

  it('markPlaced throws after confirmed order -> still ordered, error logged', async () => {
    const { lock, run } = setup()
    lock.markPlaced.mockImplementation(() => { throw new Error('disk') })
    expect(await run()).toMatchObject({ kind: 'ordered', orderId: '702-1234567-1234567' })
    expect(console.error).toHaveBeenCalled()
  })

  it('aborts on ASIN mismatch on live page', async () => {
    const { driver, run } = setup({ product: PRODUCT.replace(ASIN, 'B0FTMY4YZ2') })
    const out = await run()
    expect(out.kind).toBe('aborted')
    expect((out as { reason: string }).reason).toMatch(/not buyable/)
    expect(driver.clickBuyNow).not.toHaveBeenCalled()
  })

  it('aborts when live price is over cap', async () => {
    const { driver, run } = setup({ config: { maxItemPrice: 1000 } })
    const out = await run()
    expect(out.kind).toBe('aborted')
    expect((out as { reason: string }).reason).toMatch(/not buyable/)
    expect(driver.clickBuyNow).not.toHaveBeenCalled()
  })

  it('aborts on one-click page without clicking', async () => {
    const { driver, run } = setup({ product: fx('product-oneclick.html') })
    expect((await run()).kind).toBe('aborted')
    expect(driver.clickBuyNow).not.toHaveBeenCalled()
  })

  it('aborts when openProduct throws', async () => {
    const { driver, run } = setup()
    driver.openProduct.mockRejectedValue(new Error('net'))
    expect((await run()).kind).toBe('aborted')
    expect(driver.clickBuyNow).not.toHaveBeenCalled()
  })

  it('error reasons keep only the first line (no Playwright call log / cookies)', async () => {
    const { driver, run } = setup()
    driver.openProduct.mockRejectedValue(new Error('page.goto: Timeout\nCall log:\n  - cookie: x=SECRET'))
    const o = await run()
    expect(o).toMatchObject({ kind: 'aborted', reason: 'error before order: page.goto: Timeout' })
  })

  it('popup -> popup, nothing else clicked', async () => {
    const { driver, lock, run } = setup({ buyNow: 'popup' })
    expect(await run()).toEqual({ kind: 'popup', asin: ASIN })
    expect(driver.checkoutHtml).not.toHaveBeenCalled()
    expect(driver.clickPlaceOrder).not.toHaveBeenCalled()
    expect(lock.writePending).not.toHaveBeenCalled()
  })

  it('signin after Buy Now -> aborted', async () => {
    const { driver, run } = setup({ buyNow: 'signin' })
    const out = await run()
    expect(out).toMatchObject({ kind: 'aborted', reason: 'signin after Buy Now' })
    expect(driver.clickPlaceOrder).not.toHaveBeenCalled()
  })

  it('unknown after Buy Now -> aborted', async () => {
    const { driver, run } = setup({ buyNow: 'unknown' })
    expect((await run()).kind).toBe('aborted')
    expect(driver.clickPlaceOrder).not.toHaveBeenCalled()
  })

  it('checkoutHtml throws -> aborted', async () => {
    const { driver, lock, run } = setup()
    driver.checkoutHtml.mockRejectedValue(new Error('x'))
    expect((await run()).kind).toBe('aborted')
    expect(lock.writePending).not.toHaveBeenCalled()
  })

  it.each([
    ['subtotal over cap', checkout('$1,200.01'), /cap|1200/],
    ['subtotal != live price (qty 2)', checkout('$2,199.98'), /subtotal/],
    ['postal mismatch', checkout('$1,099.99', 'M5V 3L9'), /postal/],
    ['no place order button', CHECKOUT.replace('submitOrderButtonId', 'x'), /place order/i],
    ['no payment', CHECKOUT.replace('payment-option-text-default', 'x'), /payment/],
    ['no subtotal', CHECKOUT.replace('ITEMS_TAX_EXCLUSIVE', 'x'), /subtotal/],
  ])('armed aborts before clicking: %s', async (_n, html, re) => {
    const { driver, lock, run } = setup({ checkoutHtml: html })
    const out = await run()
    expect(out.kind).toBe('aborted')
    expect((out as { reason: string }).reason).toMatch(re)
    expect(driver.clickPlaceOrder).not.toHaveBeenCalled()
    expect(lock.writePending).not.toHaveBeenCalled()
  })

  const SELLER_LINK = 'seller=A3DWYIK6Y9EEQB'
  const secondItem = (html: string) => html.replace('<input type="submit"', '<p class="lineitem-seller-section"><a href="/sp?seller=A3DWYIK6Y9EEQB">Amazon.ca</a></p><input type="submit"')
  it.each([
    ['armed', 'other seller', false, CHECKOUT.replace(SELLER_LINK, 'seller=AOTHER123'), 'checkout seller not Amazon.ca'],
    ['dry run', 'other seller', true, CHECKOUT.replace(SELLER_LINK, 'seller=AOTHER123'), 'checkout seller not Amazon.ca'],
    ['armed', 'seller link missing', false, CHECKOUT.replace(SELLER_LINK, 'x=1'), 'checkout seller not Amazon.ca'],
    ['armed', 'two line items', false, secondItem(CHECKOUT), 'checkout line items != 1'],
    ['dry run', 'two line items', true, secondItem(CHECKOUT), 'checkout line items != 1'],
    ['armed', 'no seller section', false, CHECKOUT.replace('lineitem-seller-section', 'x'), 'checkout line items != 1'],
  ])('%s aborts before order on %s', async (_m, _n, dryRun, html, reason) => {
    const { driver, lock, run } = setup({ config: { dryRun }, checkoutHtml: html })
    expect(await run()).toMatchObject({ kind: 'aborted', reason })
    expect(driver.clickPlaceOrder).not.toHaveBeenCalled()
    expect(lock.writePending).not.toHaveBeenCalled()
  })

  it('armed with null expectPostal -> aborted (never order unverified)', async () => {
    const { driver, run } = setup({ config: { expectPostal: null } })
    const out = await run()
    expect(out.kind).toBe('aborted')
    expect(driver.clickPlaceOrder).not.toHaveBeenCalled()
  })

  describe('order placed by Buy Now itself', () => {
    const expectLockedUncertain = (out: unknown, driver: { clickPlaceOrder: ReturnType<typeof vi.fn> }, lock: { writePending: ReturnType<typeof vi.fn> }) => {
      expect(out).toEqual({ kind: 'uncertain', asin: ASIN, reason: 'order placed by Buy Now' })
      expect(lock.writePending).toHaveBeenCalledWith(ASIN)
      expect(driver.clickPlaceOrder).not.toHaveBeenCalled()
    }

    it('thank-you URL -> lock written, order id marked, uncertain, no Place order click', async () => {
      const { driver, lock, run } = setup({ url: CONFIRM_URL, checkoutHtml: CONFIRM })
      expectLockedUncertain(await run(), driver, lock)
      expect(lock.markPlaced).toHaveBeenCalledWith('702-1234567-1234567')
    })

    it('confirmation text on a non-thank-you URL -> same', async () => {
      const { driver, lock, run } = setup({ checkoutHtml: CONFIRM })
      expectLockedUncertain(await run(), driver, lock)
      expect(lock.markPlaced).toHaveBeenCalledWith('702-1234567-1234567')
    })

    it('in dry run too (the order already exists)', async () => {
      const { driver, lock, run } = setup({ config: { dryRun: true }, url: CONFIRM_URL, checkoutHtml: CONFIRM })
      expectLockedUncertain(await run(), driver, lock)
    })

    it('thank-you URL with no order id -> pending lock only', async () => {
      const { driver, lock, run } = setup({ url: CONFIRM_URL, checkoutHtml: '<h1>Order placed, thank you</h1>' })
      expectLockedUncertain(await run(), driver, lock)
      expect(lock.markPlaced).not.toHaveBeenCalled()
    })

    it('thank-you URL and checkoutHtml throws -> still locked and uncertain', async () => {
      const { driver, lock, run } = setup({ url: CONFIRM_URL })
      driver.checkoutHtml.mockRejectedValue(new Error('gone'))
      expectLockedUncertain(await run(), driver, lock)
      expect(lock.markPlaced).not.toHaveBeenCalled()
    })

    it("thank-you URL after an 'unknown' Buy Now result -> still locked and uncertain", async () => {
      const { driver, lock, run } = setup({ buyNow: 'unknown', url: CONFIRM_URL, checkoutHtml: CONFIRM })
      expectLockedUncertain(await run(), driver, lock)
    })

    it('writePending and markPlaced throwing -> still uncertain', async () => {
      const { driver, lock, run } = setup({ url: CONFIRM_URL, checkoutHtml: CONFIRM })
      lock.writePending.mockImplementation(() => { throw new Error('EEXIST') })
      lock.markPlaced.mockImplementation(() => { throw new Error('disk') })
      expectLockedUncertain(await run(), driver, lock)
    })
  })

  describe('late redirect after Buy Now', () => {
    it('URL turns into thank-you after checkoutHtml, html lacks confirmation text -> lock, uncertain, no click', async () => {
      const { driver, lock, run } = setup({ checkoutHtml: '<html>redirecting</html>' })
      driver.currentUrl.mockReturnValueOnce(CHECKOUT_URL).mockReturnValue(CONFIRM_URL)
      expect(await run()).toEqual({ kind: 'uncertain', asin: ASIN, reason: 'order placed by Buy Now' })
      expect(lock.writePending).toHaveBeenCalledWith(ASIN)
      expect(driver.clickPlaceOrder).not.toHaveBeenCalled()
    })

    it('non-checkout html containing an order id -> lock, uncertain, no click', async () => {
      const { driver, lock, run } = setup({ checkoutHtml: '<html>Your order 702-1234567-1234567</html>' })
      expect(await run()).toEqual({ kind: 'uncertain', asin: ASIN, reason: 'possible order after Buy Now' })
      expect(lock.writePending).toHaveBeenCalledWith(ASIN)
      expect(driver.clickPlaceOrder).not.toHaveBeenCalled()
    })

    it('normal checkout page still proceeds in dry run, no lock', async () => {
      const { driver, lock, run } = setup({ config: { dryRun: true } })
      expect((await run()).kind).toBe('dryRun')
      expect(lock.writePending).not.toHaveBeenCalled()
      expect(driver.clickPlaceOrder).not.toHaveBeenCalled()
    })
  })

  it('lock present -> aborted, driver untouched', async () => {
    const { driver, run } = setup({ lockState: { state: 'placed', at: 'x', asin: ASIN, orderId: null } })
    expect(await run()).toMatchObject({ kind: 'aborted', reason: 'locked' })
    expect(driver.openProduct).not.toHaveBeenCalled()
  })
})

describe('bank check after Place order', () => {
  beforeEach(() => {
    vi.spyOn(console, 'error').mockImplementation(() => {})
    vi.spyOn(console, 'log').mockImplementation(() => {})
  })
  afterEach(() => { vi.restoreAllMocks() })

  it('bank check -> onBankCheck once, waits verifyWaitMs, then ordered', async () => {
    const { driver, lock, run, onBankCheck } = setup()
    driver.waitAfterPlaceOrder.mockResolvedValue({ kind: 'bankCheck' })
    expect(await run()).toMatchObject({ kind: 'ordered', orderId: '702-1234567-1234567' })
    expect(onBankCheck).toHaveBeenCalledOnce()
    expect(onBankCheck).toHaveBeenCalledWith(ASIN)
    expect(driver.waitForConfirmation).toHaveBeenCalledWith(600000)
    expect(lock.markPlaced).toHaveBeenCalledWith('702-1234567-1234567')
    const line = vi.mocked(console.log).mock.calls.map(c => String(c[0])).find(l => l.includes('attempt')) ?? ''
    expect(line).toMatch(/verify \d+ms/)
  })

  it('bank check then no confirmation -> uncertain, lock stays pending', async () => {
    const { driver, lock, run } = setup()
    driver.waitAfterPlaceOrder.mockResolvedValue({ kind: 'bankCheck' })
    driver.waitForConfirmation.mockResolvedValue(null)
    expect(await run()).toMatchObject({ kind: 'uncertain', reason: 'no confirmation after bank check' })
    expect(lock.markPlaced).not.toHaveBeenCalled()
  })

  it('a throwing onBankCheck still waits for the confirmation', async () => {
    const { driver, run, onBankCheck } = setup()
    driver.waitAfterPlaceOrder.mockResolvedValue({ kind: 'bankCheck' })
    onBankCheck.mockImplementation(() => { throw new Error('ntfy down') })
    expect(await run()).toMatchObject({ kind: 'ordered' })
  })

  it('uses the configured verifyWaitMs', async () => {
    const { driver, run } = setup({ config: { verifyWaitMs: 45000 } })
    driver.waitAfterPlaceOrder.mockResolvedValue({ kind: 'bankCheck' })
    await run()
    expect(driver.waitForConfirmation).toHaveBeenCalledWith(45000)
  })
})

describe('buy modes', () => {
  beforeEach(() => {
    vi.spyOn(console, 'error').mockImplementation(() => {})
    vi.spyOn(console, 'log').mockImplementation(() => {})
  })
  afterEach(() => { vi.restoreAllMocks() })

  const H_ASIN = 'B0GJGZ278G'
  const SIGNED_IN = fx('product-buybox-signedin.html')
  const hybrid = (over: Parameters<typeof setup>[0] = {}) =>
    setup({ asin: H_ASIN, productHtml: SIGNED_IN, checkoutHtml: checkout('$29.27'), ...over, config: { buyMode: 'hybrid', ...over.config } })
  const driverCalls = (d: ReturnType<typeof setup>['driver']) =>
    Object.values(d).reduce((n, f) => n + (f as ReturnType<typeof vi.fn>).mock.calls.length, 0)

  it('hybrid posts the Buy Now form, never opens the product page', async () => {
    const { driver, run } = hybrid()
    expect(await run()).toMatchObject({ kind: 'ordered', asin: H_ASIN })
    expect(driver.submitBuyNow).toHaveBeenCalledOnce()
    expect(driver.submitBuyNow).toHaveBeenCalledWith(buyNowForm(SIGNED_IN), H_ASIN)
    expect(driver.openProduct).not.toHaveBeenCalled()
    expect(driver.clickBuyNow).not.toHaveBeenCalled()
  })

  it("hybrid without a buy now form -> aborted 'no buy now form', nothing posted", async () => {
    const { driver, lock, run } = hybrid({ productHtml: SIGNED_IN.replace('name="submit.buy-now"', 'name="submit.other"') })
    expect(await run()).toMatchObject({ kind: 'aborted', reason: 'no buy now form' })
    expect(driver.submitBuyNow).not.toHaveBeenCalled()
    expect(lock.writePending).not.toHaveBeenCalled()
  })

  it("hybrid: signin -> aborted 'signin after Buy Now'", async () => {
    const { driver, run } = hybrid({ buyNow: 'signin' })
    expect(await run()).toMatchObject({ kind: 'aborted', reason: 'signin after Buy Now' })
    expect(driver.clickPlaceOrder).not.toHaveBeenCalled()
  })

  it('hybrid: thank-you URL after Buy Now -> uncertain, pending lock', async () => {
    const { driver, lock, run } = hybrid({ url: CONFIRM_URL })
    expect(await run()).toMatchObject({ kind: 'uncertain', reason: 'order placed by Buy Now' })
    expect(lock.writePending).toHaveBeenCalledWith(H_ASIN)
    expect(driver.clickPlaceOrder).not.toHaveBeenCalled()
  })

  it('hybrid: submitBuyNow throws -> aborted before order', async () => {
    const { driver, lock, run } = hybrid()
    driver.submitBuyNow.mockRejectedValue(new Error('evaluate failed'))
    expect(await run()).toMatchObject({ kind: 'aborted', reason: 'error before order: evaluate failed' })
    expect(lock.writePending).not.toHaveBeenCalled()
  })

  it('dry run in hybrid -> dryRun, Place order never clicked', async () => {
    const { driver, lock, run } = hybrid({ config: { dryRun: true } })
    expect((await run()).kind).toBe('dryRun')
    expect(driver.submitBuyNow).toHaveBeenCalledOnce()
    expect(driver.clickPlaceOrder).not.toHaveBeenCalled()
    expect(lock.writePending).not.toHaveBeenCalled()
  })

  it("the attempt log line names the mode: '(hybrid)'", async () => {
    const { run } = hybrid()
    await run()
    const line = vi.mocked(console.log).mock.calls.map(c => String(c[0])).find(l => l.includes('attempt')) ?? ''
    expect(line).toContain(`attempt ${H_ASIN} (hybrid): ordered`)
  })

  it('browser mode uses openProduct + clickBuyNow, never submitBuyNow', async () => {
    const { driver, run } = setup()
    expect((await run()).kind).toBe('ordered')
    expect(driver.openProduct).toHaveBeenCalledWith(ASIN)
    expect(driver.clickBuyNow).toHaveBeenCalledOnce()
    expect(driver.submitBuyNow).not.toHaveBeenCalled()
  })

  it.each(['browser', 'hybrid'] as const)('%s: product HTML not buyable -> aborted before any driver call', async (buyMode) => {
    const { driver, run } = setup({ config: { buyMode }, productHtml: fx('product-oos-thirdparty.html') })
    const out = await run()
    expect(out).toMatchObject({ kind: 'aborted' })
    expect((out as { reason: string }).reason).toMatch(/not buyable/)
    // saveEvidence runs after every failed attempt; nothing else may.
    expect(driverCalls(driver) - driver.saveEvidence.mock.calls.length).toBe(0)
  })
})

describe('direct mode (Buy Now and Place order posted from Node)', () => {
  beforeEach(() => {
    vi.spyOn(console, 'error').mockImplementation(() => {})
    vi.spyOn(console, 'log').mockImplementation(() => {})
  })
  afterEach(() => { vi.restoreAllMocks() })

  const D_ASIN = 'B0GJGZ278G'
  const SIGNED_IN = fx('product-buybox-signedin.html')
  const HTTP = fx('checkout-http.html')
  const BANK_URL = 'https://www.amazon.ca/checkout/p/p-1/spc/place-order?verify=1'
  const direct = (over: Parameters<typeof setup>[0] = {}) =>
    setup({ asin: D_ASIN, productHtml: SIGNED_IN, ...over, config: { buyMode: 'direct', ...over.config } })

  it('posts Buy Now and Place order from Node; Chrome never loads or clicks', async () => {
    const { driver, lock, run } = direct()
    expect(await run()).toMatchObject({ kind: 'ordered', asin: D_ASIN, orderId: '702-1234567-1234567' })
    expect(driver.requestBuyNow).toHaveBeenCalledWith(buyNowForm(SIGNED_IN), D_ASIN)
    expect(driver.requestPlaceOrder).toHaveBeenCalledWith(placeOrderForm(HTTP), CHECKOUT_URL)
    expect(lock.markPlaced).toHaveBeenCalledWith('702-1234567-1234567')
    for (const f of [driver.openProduct, driver.clickBuyNow, driver.submitBuyNow, driver.checkoutHtml, driver.clickPlaceOrder]) {
      expect(f).not.toHaveBeenCalled()
    }
  })

  it('dry run never posts Place order', async () => {
    const { driver, lock, run } = direct({ config: { dryRun: true } })
    expect((await run()).kind).toBe('dryRun')
    expect(driver.requestBuyNow).toHaveBeenCalledOnce()
    expect(driver.requestPlaceOrder).not.toHaveBeenCalled()
    expect(lock.writePending).not.toHaveBeenCalled()
  })

  it('writes the pending lock before posting Place order', async () => {
    const { driver, lock, run } = direct()
    await run()
    expect(lock.writePending).toHaveBeenCalledWith(D_ASIN)
    expect(lock.writePending.mock.invocationCallOrder[0]).toBeLessThan(driver.requestPlaceOrder.mock.invocationCallOrder[0])
  })

  it('bank check -> onBankCheck, showInBrowser, then ordered', async () => {
    const { driver, run, onBankCheck } = direct()
    driver.requestPlaceOrder.mockResolvedValue({ html: fx('bankcheck.html'), url: BANK_URL })
    expect(await run()).toMatchObject({ kind: 'ordered', orderId: '702-1234567-1234567' })
    expect(onBankCheck).toHaveBeenCalledWith(D_ASIN)
    expect(driver.showInBrowser).toHaveBeenCalledWith(BANK_URL)
    expect(onBankCheck.mock.invocationCallOrder[0]).toBeLessThan(driver.showInBrowser.mock.invocationCallOrder[0])
    expect(driver.waitForConfirmation).toHaveBeenCalledWith(600000)
  })

  it('bank check: a failing showInBrowser still waits for the confirmation', async () => {
    const { driver, run } = direct()
    driver.requestPlaceOrder.mockResolvedValue({ html: fx('bankcheck.html'), url: BANK_URL })
    driver.showInBrowser.mockRejectedValue(new Error('goto failed'))
    expect(await run()).toMatchObject({ kind: 'ordered' })
  })

  it('bank check then no confirmation -> uncertain, lock pending', async () => {
    const { driver, lock, run } = direct()
    driver.requestPlaceOrder.mockResolvedValue({ html: fx('bankcheck.html'), url: BANK_URL })
    driver.waitForConfirmation.mockResolvedValue(null)
    expect(await run()).toMatchObject({ kind: 'uncertain', reason: 'no confirmation after bank check' })
    expect(lock.markPlaced).not.toHaveBeenCalled()
  })

  it('Place order throws -> uncertain, lock pending, never retried', async () => {
    const { driver, lock, run } = direct()
    driver.requestPlaceOrder.mockRejectedValue(new Error('socket hang up'))
    expect(await run()).toMatchObject({ kind: 'uncertain', reason: 'error after Place order: socket hang up' })
    expect(driver.requestPlaceOrder).toHaveBeenCalledOnce()
    expect(lock.writePending).toHaveBeenCalled()
    expect(lock.markPlaced).not.toHaveBeenCalled()
  })

  it("unknown page after Place order -> uncertain 'unknown page after Place order'", async () => {
    const { driver, lock, run } = direct()
    driver.requestPlaceOrder.mockResolvedValue({ html: HTTP, url: CHECKOUT_URL })
    expect(await run()).toMatchObject({ kind: 'uncertain', reason: 'unknown page after Place order' })
    expect(lock.markPlaced).not.toHaveBeenCalled()
  })

  it.each([false, true])("no place order form -> aborted before the lock (dryRun %s)", async (dryRun) => {
    const { driver, lock, run } = direct({ config: { dryRun }, buyNowPage: { html: HTTP.replace('id="spc-form"', 'id="x"'), url: CHECKOUT_URL } })
    expect(await run()).toMatchObject({ kind: 'aborted', reason: 'no place order form' })
    expect(lock.writePending).not.toHaveBeenCalled()
    expect(driver.requestPlaceOrder).not.toHaveBeenCalled()
  })

  it("sold out at checkout -> aborted 'sold out at checkout'", async () => {
    const { driver, lock, run } = direct({ buyNowPage: { html: fx('checkout-soldout.html'), url: CHECKOUT_URL } })
    expect(await run()).toMatchObject({ kind: 'aborted', reason: 'sold out at checkout' })
    expect(driver.requestPlaceOrder).not.toHaveBeenCalled()
    expect(lock.writePending).not.toHaveBeenCalled()
  })

  it('checkout gates run on the HTTP page: subtotal over the cap aborts', async () => {
    const { driver, run } = direct({ config: { maxItemPrice: 30 }, buyNowPage: { html: HTTP.replace('$29.27', '$30.50'), url: CHECKOUT_URL } })
    expect(await run()).toMatchObject({ kind: 'aborted', reason: 'subtotal 30.5 > cap 30' })
    expect(driver.requestPlaceOrder).not.toHaveBeenCalled()
  })

  it("sign-in page after Buy Now -> aborted 'signin after Buy Now'", async () => {
    const { run } = direct({ buyNowPage: { html: '<html>sign in</html>', url: 'https://www.amazon.ca/ap/signin?x=1' } })
    expect(await run()).toMatchObject({ kind: 'aborted', reason: 'signin after Buy Now' })
  })

  it('thank-you page after Buy Now -> uncertain, pending lock, no Place order', async () => {
    const { driver, lock, run } = direct({ buyNowPage: { html: CONFIRM, url: CONFIRM_URL } })
    expect(await run()).toMatchObject({ kind: 'uncertain', reason: 'order placed by Buy Now' })
    expect(lock.writePending).toHaveBeenCalledWith(D_ASIN)
    expect(lock.markPlaced).toHaveBeenCalledWith('702-1234567-1234567')
    expect(driver.requestPlaceOrder).not.toHaveBeenCalled()
  })

  it('Buy Now request throws -> aborted before order', async () => {
    const { driver, lock, run } = direct()
    driver.requestBuyNow.mockRejectedValue(new Error('timeout'))
    expect(await run()).toMatchObject({ kind: 'aborted', reason: 'error before order: timeout' })
    expect(lock.writePending).not.toHaveBeenCalled()
  })

  it('a failed attempt saves the HTTP page as evidence', async () => {
    const soldOut = fx('checkout-soldout.html')
    const { driver, run } = direct({ buyNowPage: { html: soldOut, url: CHECKOUT_URL } })
    await run()
    expect(driver.saveEvidence).toHaveBeenCalledWith('sold out at checkout', soldOut)
  })
})
