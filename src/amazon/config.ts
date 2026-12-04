import { normalisePostal } from './parse.ts'

export interface AmazonConfig {
  asins: string[]
  pollMs: number
  maxItemPrice: number
  dryRun: boolean
  expectPostal: string | null
  healthcheckUrl?: string
}

const DEFAULT_ASINS = ['B0DGYL8TDZ', 'B0FTMY4YZ2']
const ASIN_RE = /^[A-Z0-9]{10}$/

function unset(v: string | undefined): v is undefined | '' {
  return v === undefined || v.trim() === ''
}

export function parseAmazonConfig(env: NodeJS.ProcessEnv): AmazonConfig {
  let asins = DEFAULT_ASINS
  if (!unset(env.AMAZON_ASINS)) {
    asins = env.AMAZON_ASINS!.split(',').map((s) => s.trim())
    const bad = asins.find((a) => !ASIN_RE.test(a))
    if (bad !== undefined) throw new Error(`AMAZON_ASINS: invalid ASIN "${bad}"`)
  }

  let pollMs = 10000
  if (!unset(env.AMAZON_POLL_MS)) {
    const n = Number(env.AMAZON_POLL_MS)
    // 0 = no wait between checks (owner's choice, 2026-12-04). Blocks still back off (watcher).
    if (!Number.isInteger(n) || n < 0) {
      throw new Error(`AMAZON_POLL_MS must be a whole number >= 0, got "${env.AMAZON_POLL_MS}"`)
    }
    pollMs = n
  }

  let maxItemPrice = 1200
  if (!unset(env.AMAZON_MAX_ITEM_PRICE)) {
    const n = Number(env.AMAZON_MAX_ITEM_PRICE)
    if (!Number.isFinite(n) || n <= 0) {
      throw new Error(`AMAZON_MAX_ITEM_PRICE must be a positive number, got "${env.AMAZON_MAX_ITEM_PRICE}"`)
    }
    maxItemPrice = n
  }

  const dryRun = env.AMAZON_DRY_RUN !== 'false'
  const expectPostal = unset(env.AMAZON_EXPECT_POSTAL) ? null : normalisePostal(env.AMAZON_EXPECT_POSTAL!)
  if (!dryRun && expectPostal === null) {
    throw new Error('AMAZON_EXPECT_POSTAL is required when AMAZON_DRY_RUN=false')
  }

  const healthcheckUrl = unset(env.AMAZON_HEALTHCHECK_PING_URL) ? undefined : env.AMAZON_HEALTHCHECK_PING_URL

  return { asins, pollMs, maxItemPrice, dryRun, expectPostal, healthcheckUrl }
}
