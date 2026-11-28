import { getBrowser, closeBrowser } from '../src/browser.ts'

const browser = await getBrowser()
const page = await browser.newPage()
await page.setExtraHTTPHeaders({ 'Accept-Language': 'en-CA,en;q=0.9' })

try {
  await page.goto('https://www.staples.ca/products/3103551-en-sony-playstation-5-pro-console', {
    waitUntil: 'domcontentloaded', timeout: 30000,
  })
  console.log('Title:', await page.title())
  const bodyText = await page.textContent('body') ?? ''
  console.log('Price patterns:', bodyText.match(/\$[\d,]+\.?\d*/g)?.slice(0, 5))
  console.log('Stock patterns:', bodyText.match(/(In Stock|Out of Stock|Add to Cart|Sold Out|Not Available|Currently Unavailable)/gi)?.slice(0, 5))
  const html = await page.content()
  const jsonLdMatches = [...html.matchAll(/<script[^>]+application\/ld\+json[^>]*>([\s\S]*?)<\/script>/gi)]
  for (const m of jsonLdMatches) {
    if (m[1].includes('PlayStation')) {
      console.log('Full JSON-LD:', m[1].slice(0, 2000))
      try {
        const d = JSON.parse(m[1])
        let offers = d.offers
        if (Array.isArray(offers)) offers = offers[0]
        console.log('offers.price:', offers?.price)
        console.log('offers.availability:', offers?.availability)
        console.log('offers.priceCurrency:', offers?.priceCurrency)
      } catch (e: any) { console.log('parse error:', e.message) }
      break
    }
  }
  // Also check for any inline product JSON
  const priceInHtml = html.match(/"price":\s*[\d.]+/g)
  console.log('Price in HTML:', priceInHtml?.slice(0, 5))
  const stockInHtml = html.match(/"availability":\s*"[^"]+"/g)
  console.log('Availability in HTML:', stockInHtml?.slice(0, 3))
} catch (e: any) {
  console.error('Error:', e.message)
}
await closeBrowser()
