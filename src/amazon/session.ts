import { errorSummary } from '../errors.ts'
import { chromium, type BrowserContext, type Page } from 'playwright'
import { homedir } from 'node:os'
import { join } from 'node:path'
import type { BuyNowResult, CheckoutDriver } from './buyer.ts'

export const PROFILE_DIR = join(homedir(), '.ps5-amazon-chrome-profile')

export const productUrl = (asin: string): string =>
  `https://www.amazon.ca/dp/${asin}?th=1&psc=1&language=en_CA`

export interface AmazonSession {
  fetchProduct(asin: string): Promise<string>
  driver: CheckoutDriver
  // Called once if the browser context closes (window closed, browser crashed).
  onClose(cb: () => void): void
  close(): Promise<void>
}

const BUY_NOW = '#buy-now-button'
const ONE_CLICK = '#one-click-button'
const POPUP_IFRAME = '#turbo-checkout-iframe, iframe[name*="turbo"]'
const CHECKOUT_READY = '#subtotals, [data-shimmer-target="ordertotals-amount"]'
const PLACE_ORDER = '#submitOrderButtonId, #placeOrder'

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

// The driver's page; reopened if it was closed (e.g. the user closed the tab).
interface PageSource {
  live(): Promise<Page>
  current(): Page
}

function makeDriver(pages: PageSource): CheckoutDriver {
  return {
    async openProduct(asin) {
      const page = await pages.live()
      await boxed(page.goto(productUrl(asin), { waitUntil: 'domcontentloaded', timeout: 15000 }), 20000, 'goto')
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

      const branches: Promise<BuyNowResult>[] = [
        // Thank-you URLs count as 'checkout' on purpose: the buyer checks for an order placed by Buy Now itself.
        page.waitForURL(/\/(checkout|gp\/buy)\/|thankyou/i, { timeout: RACE_TIMEOUT_MS }).then(() => 'checkout' as const),
        page.waitForSelector(POPUP_IFRAME, { timeout: RACE_TIMEOUT_MS }).then(() => 'popup' as const),
        page.waitForURL(/\/ap\/(signin|mfa|cvf)/, { timeout: RACE_TIMEOUT_MS }).then(() => 'signin' as const),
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
    },

    async checkoutHtml() {
      const page = await pages.live()
      await boxed(
        page.locator(CHECKOUT_READY).first().waitFor({ timeout: 15000 }),
        17000,
        'checkout ready',
      ).catch(() => {}) // parser decides what a missing summary means
      return boxed(page.content(), STEP_TIMEOUT_MS, 'content')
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

export async function openSession(profileDir: string = PROFILE_DIR): Promise<AmazonSession> {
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

  return {
    async fetchProduct(asin) {
      const res = await context.request.get(productUrl(asin), {
        timeout: 8000,
        headers: { 'Accept-Language': 'en-CA,en;q=0.9' },
      })
      try {
        return await res.text() // non-2xx still returns body; the parser classifies it
      } finally {
        // Playwright keeps every response body (off the V8 heap) until dispose():
        // without this, memory grew ~35 GB/day and macOS SIGKILLed the process.
        await res.dispose()
      }
    },
    driver: makeDriver(pages),
    onClose(cb) {
      context.on('close', () => cb())
    },
    close: () => context.close(),
  }
}
