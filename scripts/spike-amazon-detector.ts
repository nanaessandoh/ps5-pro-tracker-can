// THROWAWAY SPIKE — measures how often Amazon.ca blocks a 10s poll from a
// logged-in Chrome profile. Detects only; never clicks anything.
//
//   npx tsx scripts/spike-amazon-detector.ts login   # once: log in to amazon.ca, then close the window
//   npx tsx scripts/spike-amazon-detector.ts         # run the detector (default 60 min, Ctrl+C to stop early)
//
// Env: SPIKE_MINUTES (default 60), SPIKE_INTERVAL_MS (default 10000)

import { chromium, type BrowserContext } from 'playwright'
import { appendFileSync, mkdirSync, writeFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'

const URL = process.env.SPIKE_URL ?? 'https://www.amazon.ca/dp/B0DGYL8TDZ?th=1&psc=1&language=en_CA'
const PROFILE_DIR = join(homedir(), '.ps5-amazon-chrome-profile')
const OUT_DIR = join(process.cwd(), 'spike-output')
const INTERVAL_MS = Number(process.env.SPIKE_INTERVAL_MS ?? 10000)
const MINUTES = Number(process.env.SPIKE_MINUTES ?? 60)
const PRICE_LIMIT = 1200

type Status = 'ok' | 'blocked' | 'error'

interface Sample {
  status: Status
  ms: number
  http: number | null
  loggedIn: boolean
  buyNow: boolean
  soldByAmazon: boolean
  price: number | null
  avail: string
  note: string
}

const PRICE_BLOCK_IDS = ['corePrice_feature_div', 'corePriceDisplay_desktop_feature_div', 'apex_desktop']

function parsePrice(html: string): number | null {
  for (const id of PRICE_BLOCK_IDS) {
    const i = html.indexOf(`id="${id}"`)
    if (i === -1) continue
    const section = html.slice(i, i + 6000)
    const m = section.match(/class="a-offscreen"[^>]*>\$?([\d,]+\.?\d*)<\/span>/)
    if (m) return parseFloat(m[1].replace(/,/g, ''))
  }
  return null
}

function soldByAmazon(html: string): boolean {
  // Look in the buy box seller areas only, not the whole page.
  for (const id of ['merchantInfoFeature_feature_div', 'merchant-info', 'offerDisplayFeatures_desktop', 'tabular-buybox']) {
    const i = html.indexOf(`id="${id}"`)
    if (i !== -1 && /Amazon\.ca/.test(html.slice(i, i + 4000))) return true
  }
  return false
}

function analyse(html: string, http: number, ms: number): Sample {
  const base = { ms, http, loggedIn: false, buyNow: false, soldByAmazon: false, price: null, avail: '', note: '' }
  if (html.includes('validateCaptcha')) return { ...base, status: 'blocked', note: 'captcha interstitial' }
  if (http === 503) return { ...base, status: 'blocked', note: 'http 503' }
  if (!html.includes('productTitle')) return { ...base, status: 'blocked', note: 'no productTitle' }
  const avail = html.match(/id="availability"[^>]*>[\s\S]*?<span[^>]*>\s*([^<]+?)\s*<\/span>/)?.[1]?.trim() ?? ''
  return {
    ...base,
    status: 'ok',
    loggedIn: !/Hello, sign in/i.test(html),
    buyNow: html.includes('id="buy-now-button"'),
    soldByAmazon: soldByAmazon(html),
    price: parsePrice(html),
    avail,
  }
}

async function openProfile(headless: boolean): Promise<BrowserContext> {
  return chromium.launchPersistentContext(PROFILE_DIR, { channel: 'chrome', headless, viewport: null, handleSIGINT: false, handleSIGTERM: false, handleSIGHUP: false })
}

async function login() {
  const ctx = await openProfile(false)
  const page = ctx.pages()[0] ?? (await ctx.newPage())
  await page.goto('https://www.amazon.ca/gp/sign-in.html', { timeout: 60000 })
  console.log('Log in to amazon.ca in the opened window (tick "Keep me signed in"), then close the window.')
  await new Promise<void>(resolve => ctx.on('close', () => resolve()))
}

async function run() {
  mkdirSync(OUT_DIR, { recursive: true })
  const csv = join(OUT_DIR, `amazon-${new Date().toISOString().replace(/[:.]/g, '-')}.csv`)
  appendFileSync(csv, 'time,status,ms,http,loggedIn,buyNow,soldByAmazon,price,avail,note\n')
  const savedKinds = new Set<string>()

  const ctx = await openProfile(false)
  const counts: Record<Status, number> = { ok: 0, blocked: 0, error: 0 }
  let hits = 0
  let totalMs = 0
  const started = Date.now()
  const deadline = started + MINUTES * 60_000

  const summary = () => {
    const n = counts.ok + counts.blocked + counts.error
    const pct = (k: Status) => (n ? ((counts[k] / n) * 100).toFixed(1) : '0')
    console.log(
      `\n== ${((Date.now() - started) / 60000).toFixed(1)} min, ${n} checks: ` +
        `ok ${counts.ok} (${pct('ok')}%), blocked ${counts.blocked} (${pct('blocked')}%), error ${counts.error} (${pct('error')}%), ` +
        `avg ${n ? Math.round(totalMs / n) : 0} ms, would-buy hits ${hits}\n   CSV: ${csv}\n`,
    )
  }

  let stop = false
  process.on('SIGINT', () => (stop = true))

  while (!stop && Date.now() < deadline) {
    const t0 = Date.now()
    let s: Sample
    try {
      const res = await ctx.request.get(URL, {
        timeout: 8000,
        headers: { 'Accept-Language': 'en-CA,en;q=0.9' },
      })
      const html = await res.text()
      s = analyse(html, res.status(), Date.now() - t0)
      const kind = s.status === 'ok' ? 'ok' : `blocked-${s.note.replace(/\W+/g, '_')}`
      if (!savedKinds.has(kind)) {
        savedKinds.add(kind)
        writeFileSync(join(OUT_DIR, `sample-${kind}.html`), html)
      }
    } catch (err) {
      s = { status: 'error', ms: Date.now() - t0, http: null, loggedIn: false, buyNow: false, soldByAmazon: false, price: null, avail: '', note: err instanceof Error ? err.message.split('\n')[0] : String(err) }
    }

    counts[s.status]++
    totalMs += s.ms
    const wouldBuy = s.buyNow && s.soldByAmazon && s.price !== null && s.price <= PRICE_LIMIT
    if (wouldBuy) hits++
    appendFileSync(csv, [new Date().toISOString(), s.status, s.ms, s.http, s.loggedIn, s.buyNow, s.soldByAmazon, s.price, JSON.stringify(s.avail), JSON.stringify(s.note)].join(',') + '\n')
    console.log(
      `${new Date().toLocaleTimeString()} ${s.status.padEnd(7)} ${String(s.ms).padStart(5)}ms http=${s.http} ` +
        `login=${s.loggedIn} buyNow=${s.buyNow} amazonSeller=${s.soldByAmazon} price=${s.price} "${s.avail}" ${s.note}${wouldBuy ? '  <-- WOULD BUY' : ''}`,
    )
    if ((counts.ok + counts.blocked + counts.error) % 60 === 0) summary()

    const wait = INTERVAL_MS - (Date.now() - t0)
    if (wait > 0 && !stop) await new Promise(r => setTimeout(r, wait))
  }

  summary()
  await ctx.close()
}

if (process.argv[2] === 'login') await login()
else await run()
