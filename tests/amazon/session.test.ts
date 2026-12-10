import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'

const never = () => new Promise<never>(() => {})

interface LocatorOpts {
  count?: Record<string, number>
  attrs?: Record<string, string | null>
  visible?: Record<string, boolean>
  text?: Record<string, string>
}

function makePage(o: LocatorOpts = {}) {
  const clicks: string[] = []
  const locator = (sel: string) => {
    const l: Record<string, unknown> = {
      first: () => l,
      filter: vi.fn(() => l),
      count: async () => o.count?.[sel] ?? (sel === '#buy-now-button' ? 1 : 0),
      getAttribute: async (name: string) => o.attrs?.[name] ?? null,
      click: vi.fn(async () => { clicks.push(sel) }),
      // An explicit visible-state wait settles only for selectors marked visible.
      waitFor: vi.fn((opts?: { state?: string }) =>
        opts?.state === 'visible' && !o.visible?.[sel] ? never() : Promise.resolve()),
      isVisible: async () => o.visible?.[sel] ?? false,
      textContent: async () => o.text?.[sel] ?? null,
    }
    return l
  }
  return {
    clicks,
    goto: vi.fn(async () => null),
    content: vi.fn(async () => '<html>page</html>'),
    url: vi.fn(() => 'https://www.amazon.ca/dp/X'),
    isClosed: vi.fn(() => false),
    locator: vi.fn(locator),
    waitForURL: vi.fn((_re: RegExp, _o?: unknown): Promise<void> => never()),
    waitForSelector: vi.fn((_s: string, _o?: unknown): Promise<unknown> => never()),
    waitForFunction: vi.fn(async (_fn: unknown, _arg?: unknown, _o?: unknown): Promise<unknown> => true),
    screenshot: vi.fn(async (_o?: unknown) => Buffer.from('')),
    evaluate: vi.fn(async (..._a: unknown[]): Promise<unknown> => 'Chrome-UA'),
  }
}

let page: ReturnType<typeof makePage>
const request = { get: vi.fn(), post: vi.fn() }
const context = {
  pages: vi.fn(() => [page]),
  newPage: vi.fn(async () => page),
  request,
  cookies: vi.fn(async (_url?: string) => [{ name: 'session-id', value: 'S' }, { name: 'at-acbca', value: 'T' }]),
  close: vi.fn(async () => {}),
  on: vi.fn((_e: string, _cb: () => void) => context),
}
const launchPersistentContext = vi.fn(async (..._a: unknown[]) => context)

vi.mock('playwright', () => ({ chromium: { launchPersistentContext: (...a: unknown[]) => launchPersistentContext(...a) } }))

import { mkdtempSync, readFileSync, statSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { openSession, productUrl, cookieHeader, PROFILE_DIR, PLACE_ORDER, PROCEED_TO_CHECKOUT } from '../../src/amazon/session.ts'

const BUYBOX = readFileSync(new URL('./fixtures/product-buybox-signedin.html', import.meta.url), 'utf8')

// A response body whose cancel() is observable.
function body(chunks: string[]) {
  let cancelled = false
  let i = 0
  const enc = new TextEncoder()
  const stream = new ReadableStream<Uint8Array>({
    pull(c) { if (i < chunks.length) c.enqueue(enc.encode(chunks[i++])); else c.close() },
    cancel() { cancelled = true },
  }, { highWaterMark: 0 })
  return { stream, cancelled: () => cancelled }
}

const fetchMock = vi.fn(async (_url: string, _init: { headers: Record<string, string>; signal: AbortSignal }) =>
  new Response('<body>ok</body>', { status: 200 }))

beforeEach(() => {
  vi.clearAllMocks()
  vi.useRealTimers()
  vi.spyOn(console, 'warn').mockImplementation(() => {})
  page = makePage()
  request.get.mockResolvedValue({ text: async () => '<body>ok</body>', dispose: vi.fn() })
  vi.stubGlobal('fetch', fetchMock)
})

afterEach(() => { vi.unstubAllGlobals() })

describe('openSession', () => {
  it('launches persistent real Chrome with signal handling disabled', async () => {
    await openSession('/tmp/profile')
    expect(launchPersistentContext).toHaveBeenCalledWith(
      '/tmp/profile',
      expect.objectContaining({
        channel: 'chrome', headless: false, viewport: null,
        handleSIGINT: false, handleSIGTERM: false, handleSIGHUP: false,
      }),
    )
  })

  it('defaults to PROFILE_DIR and builds product urls', async () => {
    await openSession()
    expect(launchPersistentContext.mock.calls[0]![0]).toBe(PROFILE_DIR)
    expect(productUrl('B0DGYL8TDZ')).toBe('https://www.amazon.ca/dp/B0DGYL8TDZ?th=1&psc=1&language=en_CA')
  })

  it('fetchProduct sends the context cookies and Chrome user agent', async () => {
    const s = await openSession('/tmp/p')
    await s.fetchProduct('B0DGYL8TDZ')
    expect(context.cookies).toHaveBeenCalledWith('https://www.amazon.ca')
    const [url, init] = fetchMock.mock.calls[0]!
    expect(url).toBe(productUrl('B0DGYL8TDZ'))
    expect(init.headers).toEqual(expect.objectContaining({
      Cookie: 'session-id=S; at-acbca=T',
      'User-Agent': 'Chrome-UA',
      'Accept-Language': 'en-CA,en;q=0.9',
    }))
  })

  it('fetchProduct reads the user agent once, at open', async () => {
    const s = await openSession('/tmp/p')
    await s.fetchProduct('A')
    await s.fetchProduct('A')
    expect(page.evaluate).toHaveBeenCalledOnce()
  })

  it('fetchProduct returns only the buy box and cancels the body', async () => {
    const page1 = BUYBOX + '<div>REVIEWS</div>'
    const b = body([page1.slice(0, 500), page1.slice(500)])
    fetchMock.mockResolvedValueOnce(new Response(b.stream, { status: 200 }))
    const s = await openSession('/tmp/p')
    const html = await s.fetchProduct('B0GJGZ278G')
    expect(html.endsWith('</form>')).toBe(true)
    expect(html).not.toContain('REVIEWS')
    expect(b.cancelled()).toBe(true)
  })

  it('fetchProduct returns the body for non-2xx', async () => {
    fetchMock.mockResolvedValueOnce(new Response('<html>x</html>', { status: 503 }))
    const s = await openSession('/tmp/p')
    expect(await s.fetchProduct('A')).toBe('<html>x</html>')
  })

  it('fetchProduct passes an 8000 ms timeout signal', async () => {
    const timeout = vi.spyOn(AbortSignal, 'timeout')
    const s = await openSession('/tmp/p')
    await s.fetchProduct('A')
    expect(timeout).toHaveBeenCalledWith(8000)
    expect(fetchMock.mock.calls[0]![1].signal).toBeInstanceOf(AbortSignal)
  })

  it('fetchProduct rejects when fetch fails', async () => {
    fetchMock.mockRejectedValueOnce(new Error('timed out'))
    const s = await openSession('/tmp/p')
    await expect(s.fetchProduct('A')).rejects.toThrow('timed out')
  })

  it('cookieHeader joins name=value pairs with "; "', () => {
    expect(cookieHeader([{ name: 'a', value: '1' }, { name: 'b', value: '2' }])).toBe('a=1; b=2')
    expect(cookieHeader([])).toBe('')
  })

  it('close closes the context', async () => {
    const s = await openSession('/tmp/p')
    await s.close()
    expect(context.close).toHaveBeenCalled()
  })
})

describe('closed browser', () => {
  it('onClose fires the callback when the context closes', async () => {
    const s = await openSession('/tmp/p')
    const cb = vi.fn()
    s.onClose(cb)
    const handlers = context.on.mock.calls.filter(c => c[0] === 'close').map(c => c[1])
    expect(handlers.length).toBeGreaterThan(0)
    for (const h of handlers) h()
    expect(cb).toHaveBeenCalledTimes(1)
  })

  it('driver opens a fresh page when the current one was closed', async () => {
    const s = await openSession('/tmp/p')
    const old = page
    old.isClosed.mockReturnValue(true)
    const fresh = makePage()
    context.newPage.mockResolvedValueOnce(fresh)
    await s.driver.openProduct('B0DGYL8TDZ')
    expect(context.newPage).toHaveBeenCalledTimes(1)
    expect(fresh.goto).toHaveBeenCalledTimes(1)
    expect(old.goto).not.toHaveBeenCalled()
    // later steps keep using the fresh page
    await s.driver.checkoutHtml()
    expect(fresh.content).toHaveBeenCalledTimes(2)
    expect(context.newPage).toHaveBeenCalledTimes(1)
  })
})

describe('driver.openProduct', () => {
  it('goto with waitUntil commit, waits until the buy box is fully parsed, then returns content', async () => {
    const s = await openSession('/tmp/p')
    const html = await s.driver.openProduct('B0DGYL8TDZ')
    expect(page.goto).toHaveBeenCalledWith(
      productUrl('B0DGYL8TDZ'),
      expect.objectContaining({ waitUntil: 'commit', timeout: 15000 }),
    )
    expect(page.waitForFunction).toHaveBeenCalledWith(expect.any(Function), undefined, { timeout: 10000 })
    expect(page.goto.mock.invocationCallOrder[0]).toBeLessThan(page.waitForFunction.mock.invocationCallOrder[0])
    expect(page.waitForFunction.mock.invocationCallOrder[0]).toBeLessThan(page.content.mock.invocationCallOrder[0])
    expect(html).toBe('<html>page</html>')
  })

  it('a page that never gets there is not an error: returns the content', async () => {
    page.waitForFunction.mockRejectedValue(new Error('timeout'))
    const s = await openSession('/tmp/p')
    expect(await s.driver.openProduct('B0DGYL8TDZ')).toBe('<html>page</html>')
  })

  describe('buy box ready check (runs in the page)', () => {
    type El = { nextElementSibling: El | null; parentElement: El | null }
    const el = (next: El | null = null, parent: El | null = null): El => ({ nextElementSibling: next, parentElement: parent })
    async function ready(ids: Record<string, El | undefined>): Promise<unknown> {
      const s = await openSession('/tmp/p')
      await s.driver.openProduct('B0DGYL8TDZ')
      const fn = page.waitForFunction.mock.calls[0][0] as () => unknown
      vi.stubGlobal('document', { getElementById: (id: string) => ids[id] ?? null })
      return fn()
    }

    it('false without a Buy Now button', async () => expect(await ready({ addToCart: el(el()) })).toBe(false))

    it('false while the parser is still inside #addToCart (nothing after it yet)', async () => {
      const body = el()
      const box = el(null, body)
      expect(await ready({ 'buy-now-button': el(), addToCart: el(null, box) })).toBe(false)
    })

    it('true once an element follows the form', async () =>
      expect(await ready({ 'buy-now-button': el(), addToCart: el(el()) })).toBe(true))

    it('true once an element follows an ancestor of the form', async () => {
      const box = el(el())
      expect(await ready({ 'buy-now-button': el(), addToCart: el(null, box) })).toBe(true)
    })

    it('true when the page has no #addToCart form', async () => expect(await ready({ 'buy-now-button': el() })).toBe(true))
  })
})

describe('session.park', () => {
  it('loads the product page with waitUntil commit so hybrid posts from amazon.ca', async () => {
    const s = await openSession('/tmp/p')
    await s.park('B0GJGZ278G')
    expect(page.goto).toHaveBeenCalledWith(productUrl('B0GJGZ278G'), expect.objectContaining({ waitUntil: 'commit', timeout: 15000 }))
  })

  it('never throws', async () => {
    page.goto.mockRejectedValue(new Error('net'))
    const s = await openSession('/tmp/p')
    await expect(s.park('B0GJGZ278G')).resolves.toBeUndefined()
  })
})

describe('driver.submitBuyNow', () => {
  const FORM = {
    action: 'https://www.amazon.ca/checkout/entry/buynow?asin=B0GJGZ278G',
    fields: [['ASIN', 'B0GJGZ278G'], ['quantity', '1'], ['submit.buy-now', 'Submit']] as [string, string][],
  }
  const checkoutUrl = () =>
    page.waitForURL.mockImplementation((re: RegExp) => (re.source.includes('checkout') ? Promise.resolve() : never()))

  it('submits the fields from the page with evaluate and returns checkout on the checkout URL', async () => {
    checkoutUrl()
    const s = await openSession('/tmp/p')
    expect(await s.driver.submitBuyNow(FORM, 'B0GJGZ278G')).toBe('checkout')
    expect(page.goto).not.toHaveBeenCalled()
    const [fn, arg] = page.evaluate.mock.calls.at(-1) as [(f: typeof FORM) => void, typeof FORM]
    expect(arg).toEqual(FORM)
    expect(page.clicks).toEqual([])

    // Run the in-page function against a minimal document.
    type El = { tag: string; style: Record<string, string>; children: El[]; [k: string]: unknown }
    const submit = vi.fn()
    const appended: El[] = []
    vi.stubGlobal('document', {
      createElement: (tag: string): El => ({ tag, style: {}, children: [], appendChild(c: El) { this.children.push(c) }, submit }),
      body: { appendChild: (el: El) => { appended.push(el) } },
      documentElement: null,
    })
    fn(arg)
    await new Promise(r => setTimeout(r, 5))
    expect(appended).toHaveLength(1)
    const form = appended[0]
    expect(form).toMatchObject({ tag: 'form', method: 'post', action: FORM.action })
    expect(form.children.map(c => [c.type, c.name, c.value])).toEqual(FORM.fields.map(([n, v]) => ['hidden', n, v]))
    expect(submit).toHaveBeenCalledOnce()
  })

  it('loads the product page first when the page is not on amazon.ca', async () => {
    page.url.mockReturnValue('about:blank')
    checkoutUrl()
    const s = await openSession('/tmp/p')
    expect(await s.driver.submitBuyNow(FORM, 'B0GJGZ278G')).toBe('checkout')
    expect(page.goto).toHaveBeenCalledWith(productUrl('B0GJGZ278G'), expect.objectContaining({ waitUntil: 'commit', timeout: 15000 }))
    expect(page.goto.mock.invocationCallOrder[0]).toBeLessThan(page.evaluate.mock.invocationCallOrder.at(-1)!)
  })

  it('a look-alike host is not amazon.ca', async () => {
    page.url.mockReturnValue('https://www.amazon.ca.example.com/dp/X')
    checkoutUrl()
    const s = await openSession('/tmp/p')
    await s.driver.submitBuyNow(FORM, 'B0GJGZ278G')
    expect(page.goto).toHaveBeenCalledOnce()
  })

  it('returns signin on a sign-in URL', async () => {
    page.waitForURL.mockImplementation((re: RegExp) => (re.source.includes('signin') ? Promise.resolve() : never()))
    const s = await openSession('/tmp/p')
    expect(await s.driver.submitBuyNow(FORM, 'B0GJGZ278G')).toBe('signin')
  })

  it('returns unknown when evaluate fails', async () => {
    const s = await openSession('/tmp/p')
    page.evaluate.mockRejectedValue(new Error('context destroyed'))
    expect(await s.driver.submitBuyNow(FORM, 'B0GJGZ278G')).toBe('unknown')
  })

  it('returns unknown when nothing happens before the deadline', async () => {
    vi.useFakeTimers()
    const s = await openSession('/tmp/p')
    const p = s.driver.submitBuyNow(FORM, 'B0GJGZ278G')
    await vi.advanceTimersByTimeAsync(20001)
    expect(await p).toBe('unknown')
  })
})

describe('driver.clickBuyNow', () => {
  it("returns 'popup' when the iframe selector resolves first", async () => {
    page.waitForSelector.mockResolvedValue({})
    const s = await openSession('/tmp/p')
    expect(await s.driver.clickBuyNow()).toBe('popup')
    expect(page.clicks).toEqual(['#buy-now-button'])
  })

  it("returns 'checkout' / 'signin' by URL branch", async () => {
    page.waitForURL.mockImplementation((re: RegExp) =>
      re.source.includes('checkout') ? Promise.resolve() : never())
    const s = await openSession('/tmp/p')
    expect(await s.driver.clickBuyNow()).toBe('checkout')

    page = makePage()
    page.waitForURL.mockImplementation((re: RegExp) =>
      re.source.includes('signin') ? Promise.resolve() : never())
    const s2 = await openSession('/tmp/p')
    expect(await s2.driver.clickBuyNow()).toBe('signin')
  })

  it.each([
    'https://www.amazon.ca/gp/buy/thankyou/handlers/display.html',
    'https://www.amazon.ca/thankyou?orderId=1',
  ])("routes a thank-you URL (%s) to 'checkout' so the buyer inspects it", async (url) => {
    page.waitForURL.mockImplementation((re: RegExp) => (re.test(url) && !re.source.includes('signin') ? Promise.resolve() : never()))
    const s = await openSession('/tmp/p')
    expect(await s.driver.clickBuyNow()).toBe('checkout')
  })

  it("returns 'checkout' when the Proceed to checkout side panel appears (no URL change)", async () => {
    page = makePage({ visible: { [PROCEED_TO_CHECKOUT]: true } })
    const s = await openSession('/tmp/p')
    expect(await s.driver.clickBuyNow()).toBe('checkout')
    expect(page.clicks).toEqual(['#buy-now-button'])
  })

  it('currentUrl returns the page url', async () => {
    page.url.mockReturnValue('https://www.amazon.ca/checkout/p/p-1/spc')
    const s = await openSession('/tmp/p')
    expect(s.driver.currentUrl()).toBe('https://www.amazon.ca/checkout/p/p-1/spc')
  })

  it("returns 'unknown' with no unhandled rejection when all branches reject", async () => {
    const unhandled = vi.fn()
    process.on('unhandledRejection', unhandled)
    page.waitForURL.mockRejectedValue(new Error('timeout'))
    page.waitForSelector.mockRejectedValue(new Error('timeout'))
    const base = page.locator.getMockImplementation()!
    page.locator.mockImplementation((sel: string) => {
      const l = base(sel) as Record<string, unknown>
      if (sel === PROCEED_TO_CHECKOUT) l.waitFor = vi.fn(async () => { throw new Error('timeout') })
      return l
    })
    const s = await openSession('/tmp/p')
    expect(await s.driver.clickBuyNow()).toBe('unknown')
    await new Promise(r => setTimeout(r, 20))
    process.off('unhandledRejection', unhandled)
    expect(unhandled).not.toHaveBeenCalled()
  })

  it("returns 'unknown' after 20s when no branch ever settles", async () => {
    vi.useFakeTimers()
    const s = await openSession('/tmp/p')
    const p = s.driver.clickBuyNow()
    await vi.advanceTimersByTimeAsync(20001)
    expect(await p).toBe('unknown')
  })

  it("refuses to click a 1-Click button (value text)", async () => {
    page = makePage({ attrs: { value: 'Buy with 1-Click' } })
    const s = await openSession('/tmp/p')
    expect(await s.driver.clickBuyNow()).toBe('unknown')
    expect(page.clicks).toEqual([])
  })

  it("refuses when aria-label says 1-Click", async () => {
    page = makePage({ attrs: { 'aria-label': 'Buy now with 1-Click' } })
    const s = await openSession('/tmp/p')
    expect(await s.driver.clickBuyNow()).toBe('unknown')
    expect(page.clicks).toEqual([])
  })

  it("refuses when #one-click-button is present", async () => {
    page = makePage({ count: { '#buy-now-button': 1, '#one-click-button': 1 } })
    const s = await openSession('/tmp/p')
    expect(await s.driver.clickBuyNow()).toBe('unknown')
    expect(page.clicks).toEqual([])
  })

  it("returns 'unknown' without clicking when there is no Buy Now button", async () => {
    page = makePage({ count: { '#buy-now-button': 0 } })
    const s = await openSession('/tmp/p')
    expect(await s.driver.clickBuyNow()).toBe('unknown')
    expect(page.clicks).toEqual([])
  })

  it("returns 'unknown' when the click itself fails", async () => {
    page.locator = vi.fn((sel: string) => {
      const l: Record<string, unknown> = {
        first: () => l, count: async () => (sel === '#buy-now-button' ? 1 : 0), getAttribute: async () => null,
        click: async () => { throw new Error('click failed') },
      }
      return l
    }) as never
    const s = await openSession('/tmp/p')
    expect(await s.driver.clickBuyNow()).toBe('unknown')
  })
})

describe('driver.checkoutHtml / clickPlaceOrder / waitForConfirmation', () => {
  // Not the shimmer placeholder: it renders before the Place order button does.
  it('checkoutHtml waits (15s) for Place order or Proceed to checkout, then returns content', async () => {
    const s = await openSession('/tmp/p')
    expect(await s.driver.checkoutHtml()).toBe('<html>page</html>')
    const l = page.locator.mock.results[0]!.value as { waitFor: ReturnType<typeof vi.fn> }
    expect(page.locator.mock.calls[0]![0]).toContain(`${PLACE_ORDER}, ${PROCEED_TO_CHECKOUT}`)
    expect(l.waitFor).toHaveBeenCalledWith(expect.objectContaining({ timeout: 15000 }))
    expect(page.clicks).toEqual([])
  })

  // Some items show a side panel after Buy Now ("Proceed to checkout (1 item)")
  // instead of the checkout page; Place order appears only after Proceed.
  // Hidden template elements match too; only a visible one means the page is ready.
  it('checkoutHtml waits only for visible elements, and stops on a checkout error alert', async () => {
    const s = await openSession('/tmp/p')
    await s.driver.checkoutHtml()
    const sel = page.locator.mock.calls[0]![0] as string
    expect(sel).toContain('[data-messageid="ItemQuantityUnavailableCVMessage"]')
    expect(sel).toContain('[data-messageid="STMA-purchase-level-message"]')
    expect(sel).toContain('#checkout_portal_oos_div')
    const l = page.locator.mock.results[0]!.value as { filter: ReturnType<typeof vi.fn> }
    expect(l.filter).toHaveBeenCalledWith({ visible: true })
  })

  it('side panel: clicks Proceed to checkout once, then waits for Place order', async () => {
    page = makePage({ visible: { [PROCEED_TO_CHECKOUT]: true }, text: { [PROCEED_TO_CHECKOUT]: 'Proceed to checkout (1 item)' } })
    const s = await openSession('/tmp/p')
    expect(await s.driver.checkoutHtml()).toBe('<html>page</html>')
    expect(page.clicks).toEqual([PROCEED_TO_CHECKOUT])
    const calls = page.locator.mock.calls.map(c => c[0])
    expect(calls.lastIndexOf(PLACE_ORDER)).toBeGreaterThan(calls.indexOf(PROCEED_TO_CHECKOUT))
  })

  it('side panel: Proceed without an item count is still clicked', async () => {
    page = makePage({ visible: { [PROCEED_TO_CHECKOUT]: true }, text: { [PROCEED_TO_CHECKOUT]: 'Proceed to checkout' } })
    const s = await openSession('/tmp/p')
    await s.driver.checkoutHtml()
    expect(page.clicks).toEqual([PROCEED_TO_CHECKOUT])
  })

  it('does not click Proceed when Place order is already on the page', async () => {
    page = makePage({ count: { [PLACE_ORDER]: 1 }, visible: { [PROCEED_TO_CHECKOUT]: true } })
    const s = await openSession('/tmp/p')
    await s.driver.checkoutHtml()
    expect(page.clicks).toEqual([])
  })

  it('does not click Proceed for more than 1 item (would check out the whole cart)', async () => {
    page = makePage({ visible: { [PROCEED_TO_CHECKOUT]: true }, text: { [PROCEED_TO_CHECKOUT]: 'Proceed to checkout (2 items)' } })
    const s = await openSession('/tmp/p')
    await s.driver.checkoutHtml()
    expect(page.clicks).toEqual([])
    expect(console.warn).toHaveBeenCalledWith(expect.stringContaining('2 items'))
  })

  it('does not click Proceed when it is not visible', async () => {
    page = makePage({ text: { [PROCEED_TO_CHECKOUT]: 'Proceed to checkout (1 item)' } })
    const s = await openSession('/tmp/p')
    await s.driver.checkoutHtml()
    expect(page.clicks).toEqual([])
  })

  it('clickPlaceOrder clicks once and propagates failure without retry', async () => {
    const click = vi.fn(async () => { throw new Error('boom') })
    page.locator = vi.fn(() => ({ first: () => ({ click }) })) as never
    const s = await openSession('/tmp/p')
    await expect(s.driver.clickPlaceOrder()).rejects.toThrow('boom')
    expect(click).toHaveBeenCalledTimes(1)
    expect(page.locator).toHaveBeenCalledWith('#submitOrderButtonId, #placeOrder')
  })

  it('clickPlaceOrder clicks with 10s timeout', async () => {
    const click = vi.fn(async () => {})
    page.locator = vi.fn(() => ({ first: () => ({ click }) })) as never
    const s = await openSession('/tmp/p')
    await s.driver.clickPlaceOrder()
    expect(click).toHaveBeenCalledTimes(1)
    expect(click).toHaveBeenCalledWith(expect.objectContaining({ timeout: 10000 }))
  })

  it('waitForConfirmation returns html + url on thankyou', async () => {
    page.waitForURL.mockResolvedValue(undefined)
    page.url.mockReturnValue('https://www.amazon.ca/gp/buy/thankyou/handlers/display.html')
    const s = await openSession('/tmp/p')
    expect(await s.driver.waitForConfirmation(5000)).toEqual({
      html: '<html>page</html>',
      url: 'https://www.amazon.ca/gp/buy/thankyou/handlers/display.html',
    })
    expect(page.waitForURL).toHaveBeenCalledWith(/thankyou/, expect.objectContaining({ timeout: 5000 }))
  })

  it('waitForConfirmation returns null on timeout', async () => {
    page.waitForURL.mockRejectedValue(new Error('timeout'))
    const s = await openSession('/tmp/p')
    expect(await s.driver.waitForConfirmation(100)).toBeNull()
  })

  it('waitAfterPlaceOrder returns bankCheck when the bank form appears', async () => {
    page.waitForSelector.mockImplementation((sel: string) => (sel === '#pmts-form-continue' ? Promise.resolve({}) : never()))
    const s = await openSession('/tmp/p')
    expect(await s.driver.waitAfterPlaceOrder(30000)).toEqual({ kind: 'bankCheck' })
    expect(page.waitForSelector).toHaveBeenCalledWith('#pmts-form-continue', expect.objectContaining({ state: 'attached', timeout: 30000 }))
  })

  it('waitAfterPlaceOrder returns confirmed with html and url on the thank-you URL', async () => {
    page.waitForURL.mockResolvedValue(undefined)
    page.url.mockReturnValue('https://www.amazon.ca/gp/buy/thankyou/handlers/display.html')
    const s = await openSession('/tmp/p')
    expect(await s.driver.waitAfterPlaceOrder(30000)).toEqual({
      kind: 'confirmed',
      html: '<html>page</html>',
      url: 'https://www.amazon.ca/gp/buy/thankyou/handlers/display.html',
    })
    expect(page.waitForURL).toHaveBeenCalledWith(/thankyou/, expect.objectContaining({ timeout: 30000 }))
  })

  it('waitAfterPlaceOrder returns timeout when neither comes', async () => {
    const s = await openSession('/tmp/p')
    expect(await s.driver.waitAfterPlaceOrder(50)).toEqual({ kind: 'timeout' })
  })
})

describe('time boxes and fail-closed guard', () => {
  it('getAttribute throwing refuses to click', async () => {
    page.locator = vi.fn((sel: string) => {
      const l: Record<string, unknown> = {
        first: () => l,
        count: async () => (sel === '#buy-now-button' ? 1 : 0),
        getAttribute: async () => { throw new Error('attr timeout') },
        click: vi.fn(async () => { page.clicks.push(sel) }),
      }
      return l
    }) as never
    const s = await openSession('/tmp/p')
    expect(await s.driver.clickBuyNow()).toBe('unknown')
    expect(page.clicks).toEqual([])
  })

  it('absent aria-label (null) with clean value still clicks', async () => {
    page = makePage({ attrs: { value: 'Buy Now' } })
    page.waitForSelector.mockResolvedValue({})
    const s = await openSession('/tmp/p')
    expect(await s.driver.clickBuyNow()).toBe('popup')
    expect(page.clicks).toEqual(['#buy-now-button'])
  })

  it('never-resolving Place order click rejects at its box', async () => {
    vi.useFakeTimers()
    page.locator = vi.fn(() => ({ first: () => ({ click: () => never() }) })) as never
    const s = await openSession('/tmp/p')
    const r = expect(s.driver.clickPlaceOrder()).rejects.toThrow(/timed out/)
    await vi.advanceTimersByTimeAsync(12001)
    await r
  })

  it('never-resolving goto rejects openProduct at its box', async () => {
    vi.useFakeTimers()
    page.goto.mockImplementation(() => never())
    const s = await openSession('/tmp/p')
    const r = expect(s.driver.openProduct('A')).rejects.toThrow(/timed out/)
    await vi.advanceTimersByTimeAsync(20001)
    await r
  })

  it("never-resolving count gives 'unknown' without clicking", async () => {
    vi.useFakeTimers()
    page.locator = vi.fn(() => {
      const l: Record<string, unknown> = {
        first: () => l, count: () => never(), getAttribute: async () => null,
        click: vi.fn(async () => { page.clicks.push('x') }),
      }
      return l
    }) as never
    const s = await openSession('/tmp/p')
    const p = s.driver.clickBuyNow()
    await vi.advanceTimersByTimeAsync(5001)
    expect(await p).toBe('unknown')
    expect(page.clicks).toEqual([])
  })

  it('never-resolving waitFor in checkoutHtml still settles with content', async () => {
    vi.useFakeTimers()
    const stuck = { waitFor: () => never(), count: async () => 0, isVisible: async () => false }
    page.locator = vi.fn(() => ({ first: () => stuck, filter: () => ({ first: () => stuck }) })) as never
    const s = await openSession('/tmp/p')
    const p = s.driver.checkoutHtml()
    await vi.advanceTimersByTimeAsync(17001)
    expect(await p).toBe('<html>page</html>')
  })
})

describe('driver.requestBuyNow / requestPlaceOrder / showInBrowser', () => {
  const FORM = {
    action: 'https://www.amazon.ca/checkout/entry/buynow?asin=B0GJGZ278G',
    fields: [['ASIN', 'B0GJGZ278G'], ['a b', 'x&y'], ['ASIN', 'dup']] as [string, string][],
  }
  const response = (over: Record<string, unknown> = {}) => ({
    text: vi.fn(async () => '<html>checkout</html>'),
    url: vi.fn(() => 'https://www.amazon.ca/checkout/p/p-1/spc'),
    dispose: vi.fn(async () => {}),
    ...over,
  })

  it('requestBuyNow posts the fields urlencoded in order, follows redirects, returns html + final url, disposes', async () => {
    const res = response()
    request.post.mockResolvedValue(res)
    const s = await openSession('/tmp/p')
    expect(await s.driver.requestBuyNow(FORM, 'B0GJGZ278G')).toEqual({
      html: '<html>checkout</html>',
      url: 'https://www.amazon.ca/checkout/p/p-1/spc',
    })
    expect(request.post).toHaveBeenCalledWith(FORM.action, {
      data: 'ASIN=B0GJGZ278G&a+b=x%26y&ASIN=dup',
      headers: {
        'content-type': 'application/x-www-form-urlencoded',
        origin: 'https://www.amazon.ca',
        referer: productUrl('B0GJGZ278G'),
        'accept-language': 'en-CA,en;q=0.9',
      },
      maxRedirects: 10,
      timeout: 15000,
    })
    expect(res.dispose).toHaveBeenCalledOnce()
  })

  it('requestPlaceOrder uses the checkout URL as referer and a 30 s timeout', async () => {
    request.post.mockResolvedValue(response())
    const s = await openSession('/tmp/p')
    await s.driver.requestPlaceOrder({ ...FORM, action: 'https://www.amazon.ca/checkout/p/p-1/spc/place-order' }, 'https://www.amazon.ca/checkout/p/p-1/spc')
    expect(request.post).toHaveBeenCalledWith(
      'https://www.amazon.ca/checkout/p/p-1/spc/place-order',
      expect.objectContaining({
        headers: expect.objectContaining({ referer: 'https://www.amazon.ca/checkout/p/p-1/spc' }),
        maxRedirects: 10,
        timeout: 30000,
      }),
    )
  })

  it('disposes the response when reading the body fails', async () => {
    const res = response({ text: vi.fn(async () => { throw new Error('body') }) })
    request.post.mockResolvedValue(res)
    const s = await openSession('/tmp/p')
    await expect(s.driver.requestBuyNow(FORM, 'B0GJGZ278G')).rejects.toThrow('body')
    expect(res.dispose).toHaveBeenCalledOnce()
  })

  it('refuses an action off amazon.ca without sending', async () => {
    const s = await openSession('/tmp/p')
    await expect(s.driver.requestPlaceOrder({ ...FORM, action: 'https://evil.example/x' }, 'https://www.amazon.ca/')).rejects.toThrow(/amazon\.ca/)
    expect(request.post).not.toHaveBeenCalled()
  })

  it('showInBrowser loads the URL in Chrome with waitUntil commit', async () => {
    const s = await openSession('/tmp/p')
    await s.driver.showInBrowser('https://www.amazon.ca/checkout/p/p-1/spc')
    expect(page.goto).toHaveBeenCalledWith('https://www.amazon.ca/checkout/p/p-1/spc', expect.objectContaining({ waitUntil: 'commit', timeout: 15000 }))
  })
})

describe('driver.saveEvidence', () => {
  it('saves the given HTML (direct mode) instead of the Chrome page, without a screenshot', async () => {
    const dir = join(mkdtempSync(join(tmpdir(), 'ev-')), 'evidence')
    const s = await openSession('/tmp/p', { evidenceDir: dir })
    const path = await s.driver.saveEvidence('sold out at checkout', '<html>http page</html>')
    expect(readFileSync(path!, 'utf8')).toBe('<html>http page</html>')
    expect(page.content).not.toHaveBeenCalled()
    expect(page.screenshot).not.toHaveBeenCalled()
  })

  it('writes page html and a screenshot to a private evidence dir and returns the html path', async () => {
    const dir = join(mkdtempSync(join(tmpdir(), 'ev-')), 'evidence')
    const s = await openSession('/tmp/p', { evidenceDir: dir })
    const path = await s.driver.saveEvidence('no place order button')
    expect(path).toMatch(new RegExp(`^${dir}/\\d{4}-\\d{2}-\\d{2}T[\\d-]+Z-no-place-order-button\\.html$`))
    expect(readFileSync(path!, 'utf8')).toBe('<html>page</html>')
    expect(page.screenshot).toHaveBeenCalledWith(expect.objectContaining({ path: path!.replace(/\.html$/, '.png'), fullPage: true }))
    expect(statSync(dir).mode & 0o777).toBe(0o700)
  })

  it('returns null instead of throwing when the page cannot be read', async () => {
    page.content.mockRejectedValue(new Error('gone'))
    const s = await openSession('/tmp/p', { evidenceDir: join(mkdtempSync(join(tmpdir(), 'ev-')), 'e') })
    expect(await s.driver.saveEvidence('x')).toBeNull()
  })
})
