import { getBrowser, closeBrowser } from '../src/browser.ts'

const browser = await getBrowser()
const page = await browser.newPage()
// Rotate user agent
await page.setExtraHTTPHeaders({
  'Accept-Language': 'en-CA,en;q=0.9',
  'User-Agent': 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36',
})

try {
  await page.goto('https://www.amazon.ca/dp/B0CZ396Q7C', {
    waitUntil: 'domcontentloaded', timeout: 30000,
  })
  console.log('Title:', await page.title())

  const html = await page.content()

  // Check JSON-LD
  const jsonLdMatches = [...html.matchAll(/<script[^>]+application\/ld\+json[^>]*>([\s\S]*?)<\/script>/gi)]
  console.log('JSON-LD blocks found:', jsonLdMatches.length)
  for (const m of jsonLdMatches) {
    console.log('JSON-LD snippet:', m[1].slice(0, 500))
    break
  }

  // Check for availability text
  const bodyText = await page.textContent('body') ?? ''
  console.log('Stock text:', bodyText.match(/(In Stock|Out of Stock|Add to Cart|Temporarily unavailable|Currently unavailable|Ships from|Only \d+ left)/gi)?.slice(0, 10))

  // Check availability element
  for (const sel of ['#availability', '#add-to-cart-button', '#buybox', '#outOfStock', '.a-color-success', '.a-color-price']) {
    const el = await page.$(sel)
    if (el) {
      const text = await el.textContent()
      console.log(`${sel}:`, text?.trim().slice(0, 100))
    }
  }

  // Check for specific Amazon availability patterns
  const availHtml = html.match(/id="availability"[^>]*>([\s\S]{0,200})/)?.[1]
  console.log('Availability HTML:', availHtml?.slice(0, 200))

  // Check data attributes
  const priceInHtml = html.match(/"priceAmount"[^,]{0,50}/g)
  console.log('priceAmount patterns:', priceInHtml?.slice(0, 3))
  const stockInHtml = html.match(/"(isEligibleForPrime|availability|isAvailable|addToCart)[^"]*"[^,]{0,50}/gi)
  console.log('Stock patterns:', stockInHtml?.slice(0, 5))
} catch (e: any) {
  console.error('Error:', e.message)
}
await closeBrowser()
