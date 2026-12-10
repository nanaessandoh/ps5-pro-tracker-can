import { errorSummary } from '../errors.ts'
import { chromium, type BrowserContext, type Page } from 'playwright'
import { mkdirSync, writeFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'
import type { AfterPlaceOrder, BuyNowResult, CheckoutDriver } from './buyer.ts'
import { AMAZON_ORIGIN, type FormRequest } from './forms.ts'
import { createBuyBoxScanner, readUntil } from './stream.ts'

export const PROFILE_DIR = join(homedir(), '.ps5-amazon-chrome-profile')
// Page HTML + screenshot of every failed attempt. Holds the delivery address and
// card hint, so it stays local and private (0700).
export const EVIDENCE_DIR = join(homedir(), '.ps5-amazon-debug')

export { AMAZON_ORIGIN }
export const productUrl = (asin: string): string =>
  `${AMAZON_ORIGIN}/dp/${asin}?th=1&psc=1&language=en_CA`

// Whole check, body included: a hung request must not stall the watcher.
const CHECK_TIMEOUT_MS = 8000
const ACCEPT_LANGUAGE = 'en-CA,en;q=0.9'
// Direct mode posts: Buy Now answered in ~1.7 s in the capture; Place order may be slower.
const BUY_NOW_POST_TIMEOUT_MS = 15000
const PLACE_ORDER_POST_TIMEOUT_MS = 30000

export const cookieHeader = (cookies: { name: string; value: string }[]): string =>
  cookies.map(c => `${c.name}=${c.value}`).join('; ')

export interface AmazonSession {
  fetchProduct(asin: string): Promise<string>
  /** Puts the Chrome page on amazon.ca (the product page), so a hybrid Buy Now posts without a page load first. Never throws. */
  park(asin: string): Promise<void>
  driver: CheckoutDriver & Required<Pick<CheckoutDriver, 'saveEvidence'>>
  // Called once if the browser context closes (window closed, browser crashed).
  onClose(cb: () => void): void
  close(): Promise<void>
}

const BUY_NOW = '#buy-now-button'
const ONE_CLICK = '#one-click-button'
const POPUP_IFRAME = '#turbo-checkout-iframe, iframe[name*="turbo"]'
export const PLACE_ORDER = '#submitOrderButtonId, #placeOrder'
// Side panel some items show after Buy Now ("Proceed to checkout (1 item)") instead
// of the checkout page; Place order appears only after it is clicked. page.locator()
// stays in the main frame, so this never reaches into the quick-checkout pop-up.
export const PROCEED_TO_CHECKOUT =
  '#attach-sidesheet-checkout-button, input[name="proceedToRetailCheckout"], ' +
  'a:has-text("Proceed to checkout"), button:has-text("Proceed to checkout"), span.a-button:has-text("Proceed to checkout")'
// Checkout alerts: item sold out between Buy Now and checkout ("Items Out of Stock" page
// or quantity-unavailable alert), or another item problem.
// Neither page ever shows Place order, so stop waiting as soon as one appears.
const CHECKOUT_ALERT =
  '[data-messageid="ItemQuantityUnavailableCVMessage"], [data-messageid="STMA-purchase-level-message"], #checkout_portal_oos_div'
// Not the shimmer placeholder: it renders before the Place order button does.
const CHECKOUT_READY = `${PLACE_ORDER}, ${PROCEED_TO_CHECKOUT}, ${CHECKOUT_ALERT}`

// Amazon's "Verify payment" step-up form (3-D Secure) after Place order.
const BANK_CHECK = '#pmts-form-continue'

const RACE_TIMEOUT_MS = 20000
const STEP_TIMEOUT_MS = 10000

// Hard time-box for calls that may not honour their own timeout. The losing
// promise gets a no-op catch so a late rejection is never unhandled.
function boxed<T>(p: Promise<T>, ms: number, what: string): Promise<T> {
  p.catch(() => {})
  let timer: ReturnType<typeof setTimeout>
  const limit = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new Error(`${what} timed out after ${ms}ms`)), ms)
  })
  return Promise.race([p, limit]).finally(() => clearTimeout(timer))
}

// Clicks "Proceed to checkout" once when the side panel is showing and the page
// has no Place order button, then waits for Place order. Proceed never orders.
// Refuses a panel for more than 1 item: that would check out the whole cart.
async function proceedFromSidePanel(page: Page): Promise<void> {
  if ((await boxed(page.locator(PLACE_ORDER).count(), 5000, 'count')) > 0) return
  const proceed = page.locator(PROCEED_TO_CHECKOUT).filter({ visible: true }).first()
  if (!(await boxed(proceed.isVisible(), 5000, 'visible'))) return
  const text = (await boxed(proceed.textContent({ timeout: 3000 }), 5000, 'text')) ?? ''
  const items = text.match(/\((\d+)\s+items?\)/i)
  if (items && Number(items[1]) !== 1) {
    console.warn(`Amazon side panel is for ${items[1]} items; not proceeding (cart has other items)`)
    return
  }
  await boxed(proceed.click({ timeout: STEP_TIMEOUT_MS }), STEP_TIMEOUT_MS + 2000, 'click Proceed to checkout')
  await boxed(page.locator(PLACE_ORDER).first().waitFor({ timeout: 15000 }), 17000, 'place order after Proceed').catch(() => {})
}

// After Buy Now (click or form post): checkout page, quick-checkout pop-up, sign-in,
// or nothing before the deadline ('unknown').
async function buyNowResult(page: Page): Promise<BuyNowResult> {
  const branches: Promise<BuyNowResult>[] = [
    // Thank-you URLs count as 'checkout' on purpose: the buyer checks for an order placed by Buy Now itself.
    page.waitForURL(/\/(checkout|gp\/buy)\/|thankyou/i, { timeout: RACE_TIMEOUT_MS }).then(() => 'checkout' as const),
    page.waitForSelector(POPUP_IFRAME, { timeout: RACE_TIMEOUT_MS }).then(() => 'popup' as const),
    page.waitForURL(/\/ap\/(signin|mfa|cvf)/, { timeout: RACE_TIMEOUT_MS }).then(() => 'signin' as const),
    // Side panel on the product page (no URL change): checkoutHtml() clicks through it.
    page.locator(PROCEED_TO_CHECKOUT).filter({ visible: true }).first().waitFor({ state: 'visible', timeout: RACE_TIMEOUT_MS }).then(() => {
      console.log('[amazon] Buy Now opened the Proceed to checkout side panel')
      return 'checkout' as const
    }),
  ]
  for (const b of branches) b.catch(() => {}) // losers must not leave unhandled rejections

  let timer: ReturnType<typeof setTimeout>
  const deadline = new Promise<BuyNowResult>(resolve => {
    timer = setTimeout(() => resolve('unknown'), RACE_TIMEOUT_MS)
  })
  try {
    return await Promise.race([Promise.any(branches).catch((): BuyNowResult => 'unknown'), deadline])
  } finally {
    clearTimeout(timer!)
  }
}

// Runs in the page. True once Buy Now exists and the HTML parser has passed the end
// of #addToCart: some element follows the form or one of its ancestors. While the
// parser is still inside the form, nothing can follow it yet.
function buyBoxParsed(): boolean {
  if (document.getElementById('buy-now-button') === null) return false
  const form = document.getElementById('addToCart')
  if (form === null) return true
  for (let n: Element | null = form; n !== null; n = n.parentElement) {
    if (n.nextElementSibling !== null) return true
  }
  return false
}

const onAmazonCa = (url: string): boolean => {
  try {
    return new URL(url).origin === AMAZON_ORIGIN
  } catch {
    return false
  }
}

// Direct mode: posts a form with Chrome's cookies (context.request shares them) and
// follows redirects. The response is disposed after reading (AGENTS.md: off-heap bodies).
async function postForm(
  context: BrowserContext,
  form: FormRequest,
  referer: string,
  timeout: number,
): Promise<{ html: string; url: string }> {
  if (!onAmazonCa(form.action)) throw new Error('refusing to post a form off amazon.ca')
  const res = await context.request.post(form.action, {
    data: new URLSearchParams(form.fields).toString(),
    headers: {
      'content-type': 'application/x-www-form-urlencoded',
      origin: AMAZON_ORIGIN,
      referer,
      'accept-language': ACCEPT_LANGUAGE,
    },
    maxRedirects: 10,
    timeout,
  })
  try {
    return { html: await res.text(), url: res.url() }
  } finally {
    await res.dispose()
  }
}

// The driver's page; reopened if it was closed (e.g. the user closed the tab).
interface PageSource {
  live(): Promise<Page>
  current(): Page
}

const slug = (s: string) => s.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 60) || 'attempt'

function makeDriver(pages: PageSource, evidenceDir: string, context: BrowserContext): AmazonSession['driver'] {
  return {
    // Progressive: returns once the whole buy box is parsed, not at DOMContentLoaded
    // (the buy box arrives at ~0.7 s of a ~1.5 s page). Waiting only for the Buy Now
    // button could miss a 1-Click button later in the same form.
    async openProduct(asin) {
      const page = await pages.live()
      await boxed(page.goto(productUrl(asin), { waitUntil: 'commit', timeout: 15000 }), 20000, 'goto')
      await boxed(page.waitForFunction(buyBoxParsed, undefined, { timeout: STEP_TIMEOUT_MS }), STEP_TIMEOUT_MS + 2000, 'buy box')
        .catch(() => {}) // not there in time: the parser reports what the page has
      return boxed(page.content(), STEP_TIMEOUT_MS, 'content')
    },

    async clickBuyNow(): Promise<BuyNowResult> {
      const page = await pages.live()
      try {
        const btn = page.locator(BUY_NOW).first()
        if ((await boxed(page.locator(BUY_NOW).count(), 5000, 'count')) === 0) return 'unknown'

        // 1-Click buttons order immediately. Never click one. A failed read must
        // refuse (reach the outer catch); null just means the attribute is absent.
        const [value, aria] = await boxed(
          Promise.all([
            btn.getAttribute('value', { timeout: 3000 }),
            btn.getAttribute('aria-label', { timeout: 3000 }),
          ]),
          5000,
          'attributes',
        )
        const oneClickEl = await boxed(page.locator(ONE_CLICK).count(), 5000, 'count')
        if (/1-click|one-click/i.test(`${value ?? ''} ${aria ?? ''}`) || oneClickEl > 0) {
          console.warn('Amazon Buy Now looks like 1-Click; refusing to click')
          return 'unknown'
        }

        await boxed(btn.click({ timeout: STEP_TIMEOUT_MS }), STEP_TIMEOUT_MS + 2000, 'click Buy Now')
      } catch (e) {
        console.warn('Amazon Buy Now click failed:', errorSummary(e))
        return 'unknown'
      }
      return buyNowResult(page)
    },

    // Chrome posts the Buy Now form itself (its cookies, its TLS), from an amazon.ca
    // page so the cookies go with it. The form comes from buyNowForm(), which never
    // returns a 1-Click form. No route(), no Node request.
    async submitBuyNow(form: FormRequest, asin: string): Promise<BuyNowResult> {
      const page = await pages.live()
      try {
        if (!onAmazonCa(page.url())) {
          await boxed(page.goto(productUrl(asin), { waitUntil: 'commit', timeout: 15000 }), 20000, 'goto')
        }
        await boxed(
          page.evaluate(({ action, fields }: FormRequest) => {
            const f = document.createElement('form')
            f.method = 'post'
            f.action = action
            f.style.display = 'none'
            for (const [name, value] of fields) {
              const input = document.createElement('input')
              input.type = 'hidden'
              input.name = name
              input.value = value
              f.appendChild(input)
            }
            ;(document.body ?? document.documentElement).appendChild(f)
            // After evaluate returns: the navigation would destroy its context.
            setTimeout(() => f.submit(), 0)
          }, form),
          STEP_TIMEOUT_MS,
          'submit Buy Now',
        )
      } catch (e) {
        console.warn('Amazon Buy Now submit failed:', errorSummary(e))
        return 'unknown'
      }
      return buyNowResult(page)
    },

    requestBuyNow: (form, asin) => postForm(context, form, productUrl(asin), BUY_NOW_POST_TIMEOUT_MS),

    requestPlaceOrder: (form, referer) => postForm(context, form, referer, PLACE_ORDER_POST_TIMEOUT_MS),

    // Direct mode, bank check: puts the page in Chrome so the owner can enter the PIN.
    async showInBrowser(url) {
      const page = await pages.live()
      await boxed(page.goto(url, { waitUntil: 'commit', timeout: 15000 }), 20000, 'goto')
    },

    async checkoutHtml() {
      const page = await pages.live()
      await boxed(
        page.locator(CHECKOUT_READY).filter({ visible: true }).first().waitFor({ timeout: 15000 }),
        17000,
        'checkout ready',
      ).catch(() => {}) // parser decides what a missing summary means
      await proceedFromSidePanel(page).catch(e => console.warn('Amazon Proceed to checkout failed:', errorSummary(e)))
      return boxed(page.content(), STEP_TIMEOUT_MS, 'content')
    },

    // html: the page Amazon answered to a direct-mode request; Chrome never showed it,
    // so there is no screenshot.
    async saveEvidence(label, html) {
      try {
        mkdirSync(evidenceDir, { recursive: true, mode: 0o700 })
        const base = join(evidenceDir, `${new Date().toISOString().replace(/[:.]/g, '-')}-${slug(label)}`)
        if (html !== undefined) {
          writeFileSync(`${base}.html`, html, { mode: 0o600 })
          return `${base}.html`
        }
        const page = await pages.live()
        writeFileSync(`${base}.html`, await boxed(page.content(), STEP_TIMEOUT_MS, 'content'), { mode: 0o600 })
        await boxed(page.screenshot({ path: `${base}.png`, fullPage: true }), STEP_TIMEOUT_MS, 'screenshot').catch(() => {})
        return `${base}.html`
      } catch (e) {
        console.warn('Amazon evidence not saved:', errorSummary(e))
        return null
      }
    },

    currentUrl() {
      return pages.current().url()
    },

    async clickPlaceOrder() {
      const page = await pages.live()
      // Single attempt, no retry: a failure may still have placed the order.
      // A click landing after this box rejects is covered by the buyer's 'uncertain' outcome + pending lock.
      await boxed(page.locator(PLACE_ORDER).first().click({ timeout: STEP_TIMEOUT_MS }), STEP_TIMEOUT_MS + 2000, 'click Place order')
    },

    async waitAfterPlaceOrder(timeoutMs) {
      const page = await pages.live()
      const branches: Promise<AfterPlaceOrder>[] = [
        page.waitForURL(/thankyou/, { timeout: timeoutMs }).then(async () => ({
          kind: 'confirmed' as const,
          html: await boxed(page.content(), STEP_TIMEOUT_MS, 'content'),
          url: page.url(),
        })),
        page.waitForSelector(BANK_CHECK, { state: 'attached', timeout: timeoutMs }).then(() => ({ kind: 'bankCheck' as const })),
      ]
      for (const b of branches) b.catch(() => {}) // losers must not leave unhandled rejections
      let timer: ReturnType<typeof setTimeout>
      const deadline = new Promise<AfterPlaceOrder>(resolve => {
        timer = setTimeout(() => resolve({ kind: 'timeout' }), timeoutMs)
      })
      try {
        return await Promise.race([Promise.any(branches).catch((): AfterPlaceOrder => ({ kind: 'timeout' })), deadline])
      } finally {
        clearTimeout(timer!)
      }
    },

    async waitForConfirmation(timeoutMs) {
      try {
        const page = await pages.live()
        await boxed(page.waitForURL(/thankyou/, { timeout: timeoutMs }), timeoutMs + 2000, 'confirmation')
        const html = await boxed(page.content(), STEP_TIMEOUT_MS, 'content')
        return { html, url: page.url() }
      } catch {
        return null
      }
    },
  }
}

export async function openSession(
  profileDir: string = PROFILE_DIR,
  { evidenceDir = EVIDENCE_DIR }: { evidenceDir?: string } = {},
): Promise<AmazonSession> {
  const context: BrowserContext = await chromium.launchPersistentContext(profileDir, {
    channel: 'chrome',
    headless: false,
    viewport: null,
    handleSIGINT: false,
    handleSIGTERM: false,
    handleSIGHUP: false,
  })
  let page = context.pages()[0] ?? (await context.newPage())
  const pages: PageSource = {
    async live() {
      if (page.isClosed()) page = await boxed(context.newPage(), STEP_TIMEOUT_MS, 'new page')
      return page
    },
    current: () => page,
  }

  // Checks go out as Chrome would sign them: its cookies (read per check, so they stay
  // current) and its user agent (read once).
  const userAgent = String(await boxed(page.evaluate(() => navigator.userAgent), STEP_TIMEOUT_MS, 'user agent'))

  return {
    // Node fetch, not context.request: only fetch can stream. Reading stops at the end
    // of the buy box (#addToCart); readUntil cancels the rest of the body.
    async fetchProduct(asin) {
      const res = await fetch(productUrl(asin), {
        headers: {
          Cookie: cookieHeader(await context.cookies(AMAZON_ORIGIN)),
          'User-Agent': userAgent,
          'Accept-Language': ACCEPT_LANGUAGE,
          Accept: 'text/html,application/xhtml+xml',
        },
        signal: AbortSignal.timeout(CHECK_TIMEOUT_MS),
      })
      if (res.body === null) return '' // non-2xx still returns a body; the parser classifies it
      return (await readUntil(res.body, createBuyBoxScanner())).html
    },
    async park(asin) {
      try {
        const live = await pages.live()
        await boxed(live.goto(productUrl(asin), { waitUntil: 'commit', timeout: 15000 }), 20000, 'goto')
      } catch (e) {
        console.warn('Amazon page not parked:', errorSummary(e))
      }
    },
    driver: makeDriver(pages, evidenceDir, context),
    onClose(cb) {
      context.on('close', () => cb())
    },
    close: () => context.close(),
  }
}
