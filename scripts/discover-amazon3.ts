import { getBrowser, closeBrowser } from '../src/browser.ts'

const browser = await getBrowser()
const page = await browser.newPage()
await page.setExtraHTTPHeaders({ 'Accept-Language': 'en-CA,en;q=0.9' })

try {
  await page.goto('https://www.amazon.ca/dp/B0FTMY4YZ2', {
    waitUntil: 'domcontentloaded', timeout: 30000,
  })
  console.log('Title:', await page.title())

  // Check key selectors
  for (const sel of ['#availability', '#add-to-cart-button', '#buybox-see-all-buying-choices', '#outOfStock', '#priceblock_ourprice', '.a-price-whole', '#corePrice_desktop']) {
    const el = await page.$(sel)
    if (el) {
      const text = await el.textContent()
      console.log(`${sel}:`, text?.trim().slice(0, 150))
    } else {
      console.log(`${sel}: NOT FOUND`)
    }
  }

  // Check availability span
  const availSpan = await page.$('#availability span')
  if (availSpan) {
    console.log('Availability span:', await availSpan.textContent())
  }

  // Check add-to-cart existence (reliable in-stock signal)
  const addToCartExists = await page.$('#add-to-cart-button') !== null
  console.log('Add to cart button exists:', addToCartExists)

  // JSON-LD
  const html = await page.content()
  const jsonLdMatches = [...html.matchAll(/<script[^>]+application\/ld\+json[^>]*>([\s\S]*?)<\/script>/gi)]
  console.log('JSON-LD blocks:', jsonLdMatches.length)
  for (const m of jsonLdMatches) {
    console.log('JSON-LD:', m[1].slice(0, 300))
    break
  }

  // Look for price in HTML
  const pricePatterns = html.match(/"priceAmount"\s*:\s*"[\d.]+"/g)
  console.log('priceAmount:', pricePatterns?.slice(0, 3))
} catch (e: any) {
  console.error('Error:', e.message)
}
await closeBrowser()
