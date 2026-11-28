import { getBrowser, closeBrowser } from '../src/browser.ts'

const browser = await getBrowser()
const page = await browser.newPage()
await page.setExtraHTTPHeaders({ 'Accept-Language': 'en-CA,en;q=0.9' })

try {
  await page.goto('https://www.ebgames.ca/shop/playstation-5-pro-console-108371', {
    waitUntil: 'domcontentloaded', timeout: 30000,
  })
  console.log('Title:', await page.title())

  const html = await page.content()

  // Check JSON-LD
  const jsonLdMatches = [...html.matchAll(/<script[^>]+application\/ld\+json[^>]*>([\s\S]*?)<\/script>/gi)]
  console.log('JSON-LD blocks found:', jsonLdMatches.length)
  for (const m of jsonLdMatches) {
    if (m[1].includes('PlayStation') || m[1].includes('PS5')) {
      console.log('JSON-LD snippet:', m[1].slice(0, 1000))
      try {
        const d = JSON.parse(m[1])
        let offers = d.offers
        if (Array.isArray(offers)) offers = offers[0]
        console.log('offers.price:', offers?.price)
        console.log('offers.availability:', offers?.availability)
      } catch {}
      break
    }
  }

  // Check for add to cart / out of stock buttons
  const bodyText = await page.textContent('body') ?? ''
  console.log('Stock text:', bodyText.match(/(Add to Cart|Out of Stock|Sold Out|Not Available|Pre-order|In Stock|Available)/gi)?.slice(0, 10))
  console.log('Price text:', bodyText.match(/\$[\d,]+\.?\d*/g)?.slice(0, 5))

  // Check for specific selectors
  for (const sel of ['[data-testid="add-to-cart"]', '.add-to-cart', '.out-of-stock', '.product-price', '[class*="price"]', '[class*="stock"]', '[class*="availability"]']) {
    const el = await page.$(sel)
    if (el) {
      const text = await el.textContent()
      console.log(`Selector ${sel}:`, text?.trim().slice(0, 100))
    }
  }

  // Print first 2000 chars of body HTML to find patterns
  const bodyEl = await page.$('body')
  const bodyHtml = await bodyEl?.innerHTML() ?? ''
  // Look for price/stock patterns in HTML
  const priceInHtml = html.match(/"price"[^,]{0,30}/g)
  console.log('Price JSON patterns:', priceInHtml?.slice(0, 5))
  const stockInHtml = html.match(/"(availability|inStock|addToCart|outOfStock|purchasable|inventoryStatus)"[^,]{0,50}/gi)
  console.log('Stock JSON patterns:', stockInHtml?.slice(0, 10))
} catch (e: any) {
  console.error('Error:', e.message)
}
await closeBrowser()
