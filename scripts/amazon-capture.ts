// CAPTURE (dry, never orders). Saves what the fast-buy modes need to know about
// Amazon.ca's real pages, from the logged-in Chrome profile:
//   - signed-in product pages (the item and the PS5) and when their buy box streams in
//   - the request Chrome sends for Buy Now, and the checkout it reaches
//   - the Buy Now form sent as an HTTP request, and the checkout HTML it returns
// It never clicks or sends Place order. Stop the Amazon agent first (one process per profile):
//
//   launchctl bootout gui/$(id -u)/com.ps5tracker.amazon
//   npx tsx scripts/amazon-capture.ts <ASIN>
//
// Output: ~/.ps5-amazon-debug/capture-<time>/ (0700; holds your address and card hint).

import { chromium, type Page } from 'playwright'
import { mkdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { PROFILE_DIR, EVIDENCE_DIR, PLACE_ORDER, PROCEED_TO_CHECKOUT, productUrl } from '../src/amazon/session.ts'

const ASIN = process.argv[2] ?? ''
// --http-only: skip the product pages, stream timings and Chrome's Buy Now (step 4 only).
const HTTP_ONLY = process.argv.includes('--http-only')
const PS5 = 'B0FTMY4YZ2'
if (!/^[A-Z0-9]{10}$/.test(ASIN)) {
  console.error('Usage: npx tsx scripts/amazon-capture.ts <ASIN> [--http-only]')
  process.exit(1)
}

const OUT = join(EVIDENCE_DIR, `capture-${new Date().toISOString().replace(/[:.]/g, '-')}`)
mkdirSync(OUT, { recursive: true, mode: 0o700 })
const save = (name: string, body: string) => writeFileSync(join(OUT, name), body, { mode: 0o600 })
const ORIGIN = 'https://www.amazon.ca'
const LANG = 'en-CA,en;q=0.9'

const decode = (s: string) =>
  s.replace(/&quot;/g, '"').replace(/&#39;/g, "'").replace(/&lt;/g, '<').replace(/&gt;/g, '>')
    .replace(/&#(\d+);/g, (_, n) => String.fromCharCode(Number(n))).replace(/&amp;/g, '&')

// Quick form reader for the capture only (the real one is src/amazon/forms.ts).
function addToCartForm(html: string): { action: string; fields: [string, string][] } | null {
  const id = html.search(/<form\b[^>]*\sid="addToCart"/)
  if (id === -1) return null
  const end = html.indexOf('</form>', id)
  const form = html.slice(id, end)
  const action = form.match(/\saction="([^"]*)"/)?.[1]
  if (!action) return null
  const fields: [string, string][] = []
  for (const [tag] of form.matchAll(/<input\b[^>]*>/g)) {
    const name = tag.match(/\sname="([^"]*)"/)?.[1]
    const type = tag.match(/\stype="([^"]*)"/)?.[1] ?? 'text'
    if (!name || type !== 'hidden') continue
    fields.push([name, decode(tag.match(/\svalue="([^"]*)"/)?.[1] ?? '')])
  }
  if (/<select\b[^>]*\sname="quantity"/.test(form)) fields.push(['quantity', '1'])
  const buy = form.match(/<input\b[^>]*\sname="submit\.buy-now"[^>]*>/)?.[0]
  if (!buy) return null
  // Chrome sends "Submit" for a submit input without a value, to the button's formaction.
  fields.push(['submit.buy-now', decode(buy.match(/\svalue="([^"]*)"/)?.[1] ?? 'Submit')])
  // Amazon's page script adds the delivery-address inputs (outside the form) to Buy Now.
  for (const name of ['dropdown-selection', 'dropdown-selection-ubb']) {
    const tag = html.match(new RegExp(`<input\\b[^>]*\\sname="${name}"[^>]*>`))?.[0]
    const v = tag?.match(/\svalue="([^"]*)"/)?.[1]
    if (v) fields.push([name, decode(v)])
  }
  const target = buy.match(/\sformaction="([^"]*)"/)?.[1] ?? action
  return { action: new URL(decode(target), ORIGIN).toString(), fields }
}

async function streamTimings(url: string, cookie: string, ua: string) {
  const markers = ['id="addToCart"', 'id="corePrice_feature_div"', 'id="availability"', 'id="buy-now-button"', 'id="productTitle"']
  const t0 = performance.now()
  const res = await fetch(url, { headers: { Cookie: cookie, 'User-Agent': ua, 'Accept-Language': LANG }, signal: AbortSignal.timeout(20000) })
  const seen: Record<string, string> = {}
  const dec = new TextDecoder()
  let html = ''
  for await (const chunk of res.body as unknown as AsyncIterable<Uint8Array>) {
    html += dec.decode(chunk, { stream: true })
    const ms = Math.round(performance.now() - t0)
    for (const m of markers) {
      const i = html.indexOf(m)
      if (i >= 0 && !(m in seen)) seen[m] = `${ms}ms @${Math.round(i / 1024)}KB`
    }
    const form = html.indexOf('id="addToCart"')
    const close = form >= 0 ? html.indexOf('</form>', form) : -1
    if (close >= 0 && !('addToCart </form>' in seen)) seen['addToCart </form>'] = `${ms}ms @${Math.round(close / 1024)}KB`
  }
  return { status: res.status, ttfbAndTotalMs: Math.round(performance.now() - t0), kb: Math.round(html.length / 1024), seen }
}

async function chromeBuyNow(page: Page) {
  const requests: { method: string; url: string; postData: string | null }[] = []
  page.on('request', r => {
    if (/handle-buy-box|\/checkout\//.test(r.url())) requests.push({ method: r.method(), url: r.url(), postData: r.postData() })
  })
  await page.goto(productUrl(ASIN), { waitUntil: 'domcontentloaded', timeout: 20000 })
  if ((await page.locator('#one-click-button').count()) > 0) throw new Error('1-Click button on page; not clicking')
  if ((await page.locator('#buy-now-button').count()) === 0) throw new Error('no Buy Now button; pick an in-stock item sold by Amazon.ca')
  const t0 = Date.now()
  await page.locator('#buy-now-button').first().click({ timeout: 10000 })
  await Promise.any([
    page.waitForURL(/\/(checkout|gp\/buy)\//, { timeout: 20000 }),
    page.locator(PLACE_ORDER).first().waitFor({ timeout: 20000 }),
    page.locator(PROCEED_TO_CHECKOUT).filter({ visible: true }).first().waitFor({ timeout: 20000 }),
  ]).catch(() => {})
  const firstMs = Date.now() - t0
  // Side panel: click "Proceed to checkout" only for 1 item, never anything else.
  const proceed = page.locator(PROCEED_TO_CHECKOUT).filter({ visible: true }).first()
  let sidePanel = false
  if ((await page.locator(PLACE_ORDER).count()) === 0 && (await proceed.isVisible())) {
    const text = (await proceed.textContent()) ?? ''
    const items = text.match(/\((\d+)\s+items?\)/i)
    if (!items || Number(items[1]) === 1) {
      sidePanel = true
      await proceed.click({ timeout: 10000 })
    }
  }
  await page.locator(PLACE_ORDER).first().waitFor({ timeout: 20000 }).catch(() => {})
  save('chrome-checkout.html', await page.content())
  await page.screenshot({ path: join(OUT, 'chrome-checkout.png'), fullPage: true }).catch(() => {})
  return { url: page.url(), firstMs, totalMs: Date.now() - t0, sidePanel, requests }
}

const context = await chromium.launchPersistentContext(PROFILE_DIR, {
  channel: 'chrome', headless: false, viewport: null,
  handleSIGINT: false, handleSIGTERM: false, handleSIGHUP: false,
})
try {
  const page = context.pages()[0] ?? (await context.newPage())
  const ua = await page.evaluate(() => navigator.userAgent)
  const cookie = (await context.cookies(ORIGIN)).map(c => `${c.name}=${c.value}`).join('; ')

  // 1. Full signed-in product pages.
  for (const [asin, name] of HTTP_ONLY ? [] : [[ASIN, 'product.html'], [PS5, 'ps5-product.html']]) {
    const res = await context.request.get(productUrl(asin), { timeout: 20000, headers: { 'Accept-Language': LANG } })
    try { save(name, await res.text()) } finally { await res.dispose() }
  }

  if (!HTTP_ONLY) {
    // 2. When the buy box streams in (Node fetch, Chrome's cookies and user agent).
    const timings = {
      item: await streamTimings(productUrl(ASIN), cookie, ua),
      ps5: await streamTimings(productUrl(PS5), cookie, ua),
    }
    save('timings.json', JSON.stringify(timings, null, 2))
    console.log('stream timings', JSON.stringify(timings, null, 2))

    // 3. Chrome's own Buy Now.
    const chrome = await chromeBuyNow(page)
    save('requests.json', JSON.stringify(chrome.requests, null, 2))
    console.log(`chrome Buy Now: first sign ${chrome.firstMs}ms, checkout ${chrome.totalMs}ms, side panel ${chrome.sidePanel}, url ${chrome.url}`)
  }

  // 4. The same form sent as an HTTP request.
  const productHtml = await (async () => {
    const res = await context.request.get(productUrl(ASIN), { timeout: 20000, headers: { 'Accept-Language': LANG } })
    try { return await res.text() } finally { await res.dispose() }
  })()
  const form = addToCartForm(productHtml)
  if (form === null) throw new Error('no #addToCart form with submit.buy-now in the product page')
  const t0 = Date.now()
  const post = await context.request.post(form.action, {
    data: new URLSearchParams(form.fields).toString(),
    headers: { 'content-type': 'application/x-www-form-urlencoded', origin: ORIGIN, referer: productUrl(ASIN), 'accept-language': LANG },
    maxRedirects: 0,
    timeout: 20000,
  })
  let location: string | null = null
  try {
    location = post.headers()['location'] ?? null
    save('buynow-response.json', JSON.stringify({
      ms: Date.now() - t0, status: post.status(), location, fieldNames: form.fields.map(([n]) => n),
    }, null, 2))
    if (location === null) save('buynow-response.html', await post.text())
  } finally {
    await post.dispose()
  }
  console.log(`HTTP Buy Now: status ${post.status()} in ${Date.now() - t0}ms, location ${location}`)
  if (location !== null) {
    const t1 = Date.now()
    const res = await context.request.get(new URL(location, ORIGIN).toString(), { timeout: 20000, headers: { 'Accept-Language': LANG } })
    try {
      save('http-checkout.html', await res.text())
      save('http-checkout.json', JSON.stringify({ ms: Date.now() - t1, status: res.status(), url: res.url() }, null, 2))
      console.log(`HTTP checkout: status ${res.status()} in ${Date.now() - t1}ms, url ${res.url()}`)
    } finally {
      await res.dispose()
    }
  }
  console.log(`Saved to ${OUT}`)
} finally {
  await context.close()
}
