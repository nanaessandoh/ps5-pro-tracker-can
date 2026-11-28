import { getBrowser, closeBrowser } from '../src/browser.ts'

const USER_AGENTS = [
  'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36',
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36',
]

const browser = await getBrowser()
const page = await browser.newPage()
await page.setExtraHTTPHeaders({
  'Accept-Language': 'en-CA,en;q=0.9',
  'Accept': 'text/html,application/xhtml+xml,application/xml;q=0.9,image/avif,image/webp,*/*;q=0.8',
})

try {
  await page.goto('https://www.amazon.ca/dp/B0FTMY4YZ2', {
    waitUntil: 'networkidle', timeout: 30000,
  })
  console.log('Title:', await page.title())

  // Try waiting for key selectors
  try {
    await page.waitForSelector('#productTitle, #availability, #outOfStock', { timeout: 10000 })
  } catch { console.log('Selector wait timed out') }

  for (const sel of ['#productTitle', '#availability', '#add-to-cart-button', '#outOfStock', '#corePrice_feature_div', '#sns-expanded-price-container', '.a-price .a-offscreen']) {
    const el = await page.$(sel)
    if (el) {
      const text = await el.textContent()
      console.log(`${sel}:`, text?.trim().slice(0, 150))
    }
  }

  const html = await page.content()
  // Check if it's a CAPTCHA or sign-in page
  if (html.includes('Enter the characters you see below') || html.includes('robot check')) {
    console.log('CAPTCHA detected!')
  }
  if (html.includes('Sign in')) {
    const bodyText = await page.textContent('body') ?? ''
    console.log('Sign-in page? First 300 chars:', bodyText.slice(0, 300))
  }

  // Look for price anywhere
  const priceInHtml = html.match(/CAD\s*[\d,]+\.?\d*/g)
  console.log('CAD prices:', priceInHtml?.slice(0, 5))

  // Check for availability text in HTML
  const availHtml = html.match(/OutOfStock|InStock|Currently unavailable|Add to cart/gi)
  console.log('Availability patterns in HTML:', availHtml?.slice(0, 5))
} catch (e: any) {
  console.error('Error:', e.message)
}
await closeBrowser()
