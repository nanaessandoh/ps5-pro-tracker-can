import { getBrowser, closeBrowser } from '../src/browser.ts'

const browser = await getBrowser()
const page = await browser.newPage()
await page.setExtraHTTPHeaders({ 'Accept-Language': 'en-CA,en;q=0.9' })

for (const url of [
  'https://www.costco.ca/p/-/4201007359',
  'https://www.costco.ca/p/-/4201007541',
]) {
  console.log('\n=== Testing:', url)
  try {
    await page.goto(url, { waitUntil: 'domcontentloaded', timeout: 30000 })
    console.log('Title:', await page.title())

    const html = await page.content()

    // JSON-LD
    const jsonLdMatches = [...html.matchAll(/<script[^>]+application\/ld\+json[^>]*>([\s\S]*?)<\/script>/gi)]
    for (const m of jsonLdMatches) {
      if (m[1].includes('PlayStation') || m[1].includes('PS5') || m[1].includes('Pro')) {
        console.log('JSON-LD:', m[1].slice(0, 600))
        try {
          const parsed = JSON.parse(m[1])
          const items = Array.isArray(parsed) ? parsed : [parsed]
          for (const d of items) {
            if (d?.['@type'] === 'Product') {
              let offers = d.offers
              if (Array.isArray(offers)) offers = offers[0]
              console.log('offers.price:', offers?.price)
              console.log('offers.availability:', offers?.availability)
            }
          }
        } catch {}
        break
      }
    }

    // Check for add-to-cart / out-of-stock
    const bodyText = await page.textContent('body') ?? ''
    console.log('Stock text:', bodyText.match(/(Add to Cart|Out of Stock|Sold Out|Temporarily|unavailable|In Stock)/gi)?.slice(0, 5))
    console.log('Price text:', bodyText.match(/\$[\d,]+\.?\d*/g)?.slice(0, 5))

    // Key selectors
    for (const sel of ['.add-to-cart', '#add-to-cart-btn', '.product-price', '[class*="price"]', '[class*="availability"]', '[class*="stock"]']) {
      const el = await page.$(sel)
      if (el) console.log(`${sel}:`, (await el.textContent())?.trim().slice(0, 100))
    }

    // Check for Cloudflare
    if (html.includes('Just a moment') || html.includes('challenge')) {
      console.log('Cloudflare detected!')
    }
  } catch (e: any) {
    console.error('Error:', e.message)
  }
}
await closeBrowser()
