import { chromium } from 'playwright-extra'
import StealthPlugin from 'puppeteer-extra-plugin-stealth'
import type { BrowserContext } from 'playwright'

chromium.use(StealthPlugin())

// Checkers only parse HTML/JSON-LD, so skip images. Do it with a Chromium flag,
// not context.route(): Playwright keeps unfinished route handlers in
// _routesInFlight, each retaining its closed page, and the heap grew ~2.3 MB
// per cycle until the process ran out of memory after ~27h.
// Scripts and stylesheets stay allowed — Cloudflare challenges need them.
const LAUNCH_ARGS = ['--no-sandbox', '--disable-dev-shm-usage', '--blink-settings=imagesEnabled=false']

// Cache the promise, not the instance, so concurrent first calls share one launch.
let pending: Promise<BrowserContext> | null = null

async function launch(): Promise<BrowserContext> {
  const browser = await chromium.launch({
    headless: true,
    args: LAUNCH_ARGS,
    // Playwright's defaults call process.exit(130) on these signals, which
    // kills the app before the "stopped" notification is sent. index.ts owns
    // signal handling and closes the browser itself.
    handleSIGINT: false,
    handleSIGTERM: false,
    handleSIGHUP: false,
  })
  const context = await browser.newContext()
  // Crash or external close: drop the cached instance so the next call relaunches.
  browser.on('disconnected', () => {
    if (current === context) {
      pending = null
      current = null
    }
  })
  current = context
  return context
}

let current: BrowserContext | null = null

// Returns a shared BrowserContext. Shared cookies (e.g. Cloudflare clearance)
// persist across cycles, which cuts repeat challenges.
export function getBrowser(): Promise<BrowserContext> {
  if (!pending) {
    pending = launch().catch(err => {
      pending = null
      throw err
    })
  }
  return pending
}

export async function closeBrowser(): Promise<void> {
  const p = pending
  pending = null
  current = null
  if (p) {
    const context = await p.catch(() => null)
    await context?.browser()?.close()
  }
}
