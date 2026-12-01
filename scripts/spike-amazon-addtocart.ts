// THROWAWAY SPIKE — detects an Amazon.ca product and tests the purchase path
// up to, but NOT including, "Place your order".
//
//   npx tsx scripts/spike-amazon-addtocart.ts "<amazon.ca product url>"            # Buy Now → read checkout
//   npx tsx scripts/spike-amazon-addtocart.ts "<amazon.ca product url>" --cart     # Add to Cart only
//
// SAFETY: this script NEVER clicks "Place your order" (full page or the Buy Now
// pop-up), any upsell, or anything on a challenge/sign-in page. The only buttons
// it clicks are Add to Cart (--cart) or Buy Now (default).
//
// Uses the same logged-in profile as spike-amazon-detector.ts (stop that first).

import { chromium, type Frame, type Page } from 'playwright'
import { mkdirSync, writeFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'

const url = process.argv[2]
const cartOnly = process.argv.includes('--cart')
if (!url?.startsWith('https://www.amazon.ca/')) {
  console.error('Usage: npx tsx scripts/spike-amazon-addtocart.ts "<https://www.amazon.ca/... url>" [--cart]')
  process.exit(1)
}

const AMAZON_CA_SELLER_ID = 'A3DWYIK6Y9EEQB'
const PROFILE_DIR = join(homedir(), '.ps5-amazon-chrome-profile')
const OUT_DIR = join(process.cwd(), 'spike-output')
mkdirSync(OUT_DIR, { recursive: true })

// Buy-box price, most specific first.
const PRICE_SELECTORS = [
  '#corePrice_feature_div .a-offscreen',
  '#corePriceDisplay_desktop_feature_div .priceToPay .a-offscreen',
  '#corePriceDisplay_desktop_feature_div .a-offscreen',
  '#apex_desktop .priceToPay .a-offscreen',
  '#apex_desktop .a-offscreen',
  '#buybox .a-price .a-offscreen',
]

const ctx = await chromium.launchPersistentContext(PROFILE_DIR, {
  channel: 'chrome', headless: false, viewport: null,
  handleSIGINT: false, handleSIGTERM: false, handleSIGHUP: false,
})
const page = ctx.pages()[0] ?? (await ctx.newPage())

const text = async (p: Page | Frame, sel: string) =>
  ((await p.locator(sel).first().textContent({ timeout: 3000 }).catch(() => '')) || '').replace(/\s+/g, ' ').trim()

async function readPrice(): Promise<string | null> {
  for (const sel of PRICE_SELECTORS) {
    const t = await text(page, sel)
    if (/\$\s?[\d,]+\.\d{2}/.test(t)) return `${t}  (via ${sel})`
  }
  return null
}

async function isChallenge(p: Page): Promise<boolean> {
  return (await p.content()).includes('validateCaptcha') || /\/ap\/(signin|mfa|cvf)/.test(p.url())
}

async function detect(): Promise<boolean> {
  const t0 = Date.now()
  await page.goto(url, { waitUntil: 'domcontentloaded', timeout: 30000 })
  if ((await isChallenge(page)) || (await page.locator('#productTitle').count()) === 0) {
    console.log('BLOCKED: challenge page or no product data. Not clicking through.')
    return false
  }
  const merchantId = await page.locator('#merchantID, input[name="merchantID"]').first().inputValue().catch(() => null)
  console.log(`Detected in ${Date.now() - t0}ms`)
  console.log(`  title:       ${await text(page, '#productTitle')}`)
  console.log(`  price:       ${(await readPrice()) ?? 'null'}`)
  console.log(`  merchantID:  ${merchantId ?? 'null'} ${merchantId === AMAZON_CA_SELLER_ID ? '(Amazon.ca)' : ''}`)
  console.log(`  addToCart:   ${(await page.locator('#add-to-cart-button').count()) > 0}   buyNow: ${(await page.locator('#buy-now-button').count()) > 0}`)
  return true
}

async function addToCart(): Promise<void> {
  if ((await page.locator('#add-to-cart-button').count()) === 0) return console.log('No Add to Cart button — nothing clicked.')
  await page.locator('#add-to-cart-button').first().click({ timeout: 10000 })
  await page.waitForTimeout(3000)
  console.log('Clicked Add to Cart. Opening cart to verify.')
  await page.goto('https://www.amazon.ca/gp/cart/view.html', { waitUntil: 'domcontentloaded', timeout: 30000 })
}

async function buyNowToCheckout(): Promise<void> {
  if ((await page.locator('#buy-now-button').count()) === 0) return console.log('No Buy Now button — nothing clicked.')
  // 1-Click buttons place the order immediately — never click one.
  const label = `${await page.locator('#buy-now-button').first().getAttribute('aria-label').catch(() => '')} ${await text(page, '#submit\\.buy-now-announce, #buy-now-button')} ${await page.locator('#buy-now-button').first().getAttribute('value').catch(() => '')}`
  if (/1-click|one-click/i.test(label) || (await page.locator('#one-click-button').count()) > 0) {
    return console.log(`STOPPED: Buy Now is a 1-Click button ("${label.trim()}") — it would order immediately. Not clicked.`)
  }
  const t0 = Date.now()
  await page.locator('#buy-now-button').first().click({ timeout: 10000 })

  // Buy Now leads to one of: full checkout page, or the quick-checkout pop-up (iframe).
  const outcome = await Promise.race([
    page.waitForURL(/\/(checkout|gp\/buy)\//, { timeout: 20000 }).then(() => 'page' as const),
    page.waitForSelector('#turbo-checkout-iframe, iframe[name*="turbo"]', { timeout: 20000 }).then(() => 'popup' as const),
    page.waitForURL(/\/ap\/(signin|mfa|cvf)/, { timeout: 20000 }).then(() => 'challenge' as const),
  ]).catch(() => 'unknown' as const)
  const ms = Date.now() - t0

  if (outcome === 'challenge' || (await isChallenge(page))) {
    console.log(`STOPPED: Amazon asked for sign-in / verification at ${page.url().split('?')[0]} — not handled.`)
  } else if (outcome === 'popup') {
    const frame = page.frameLocator('#turbo-checkout-iframe, iframe[name*="turbo"]').first()
    await frame.locator('body').waitFor({ timeout: 10000 }).catch(() => {})
    const body = ((await frame.locator('body').textContent().catch(() => '')) || '').replace(/\s+/g, ' ').trim()
    const pyo = await frame.locator('#turbo-checkout-pyo-button, input[name*="placeYourOrder"], text=/Place your order/i').count()
    console.log(`REACHED QUICK-CHECKOUT POP-UP in ${ms}ms`)
    console.log(`  pop-up text: ${body.slice(0, 500)}`)
    console.log(`  Place order button present: ${pyo > 0}  — NOT clicked`)
    const handle = await page.$('#turbo-checkout-iframe, iframe[name*="turbo"]')
    const html = await (await handle?.contentFrame())?.content().catch(() => '')
    if (html) writeFileSync(join(OUT_DIR, 'checkout-popup.html'), html)
  } else if (outcome === 'page') {
    await page.waitForLoadState('domcontentloaded')
    await page.locator('#subtotals, #subtotals-marketplace-table, #order-summary, [data-testid="order-summary"]').first().waitFor({ timeout: 15000 }).catch(() => {})
    const pyo = await page.locator('#submitOrderButtonId, input[name="placeYourOrder1"], #placeOrder, #bottomSubmitOrderButtonId').count()
    console.log(`REACHED CHECKOUT PAGE in ${ms}ms  (${page.url().split('?')[0]})`)
    console.log(`  ship to:     ${(await text(page, '#shipaddress, #deliver-to-address-text, [data-testid="shipping-address"], .displayAddressDiv')).slice(0, 120) || '(not found)'}`)
    console.log(`  payment:     ${(await text(page, '#payment-information, .pmts-instrument-display-name, [data-testid="payment-method"]')).slice(0, 120) || '(not found)'}`)
    console.log(`  summary:     ${(await text(page, '#subtotals, #subtotals-marketplace-table, #order-summary, [data-testid="order-summary"]')).slice(0, 400) || '(not found)'}`)
    console.log(`  Place order button present: ${pyo > 0}  — NOT clicked`)
    writeFileSync(join(OUT_DIR, 'checkout.html'), await page.content())
  } else {
    console.log(`Clicked Buy Now; no checkout page or pop-up recognised after ${ms}ms. URL: ${page.url().split('?')[0]}`)
    writeFileSync(join(OUT_DIR, 'after-buynow.html'), await page.content())
  }

  const shot = join(OUT_DIR, 'checkout.png')
  await page.screenshot({ path: shot }).catch(() => {})
  console.log(`  screenshot:  ${shot}`)
}

try {
  if (await detect()) {
    if (cartOnly) await addToCart()
    else await buyNowToCheckout()
  }
  console.log('\nWindow left open. Nothing was ordered — do not click Place your order. Close the window to exit.')
  await new Promise<void>(resolve => ctx.on('close', () => resolve()))
} catch (err) {
  console.error('Error:', err instanceof Error ? err.message : err)
  await ctx.close()
}
