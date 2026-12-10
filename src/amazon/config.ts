import { normalisePostal } from './parse.ts'

/** How a purchase reaches checkout and Place order (see AGENTS.md). */
export type BuyMode = 'browser' | 'hybrid' | 'direct'
// 'direct' is accepted once its implementation lands.
export const BUY_MODES: readonly BuyMode[] = ['browser', 'hybrid', 'direct']

export interface AmazonConfig {
  asins: string[]
  pollMs: number
  maxItemPrice: number
  dryRun: boolean
  expectPostal: string | null
  healthcheckUrl?: string
  buyMode: BuyMode
  /** Checks in flight at once (1–4). */
  parallelChecks: number
  /** How long to wait for the owner to enter the bank PIN after Place order. */
  verifyWaitMs: number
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

  let buyMode: BuyMode = 'hybrid'
  if (!unset(env.AMAZON_BUY_MODE)) {
    const v = env.AMAZON_BUY_MODE!.trim()
    if (!(BUY_MODES as readonly string[]).includes(v)) {
      throw new Error(`AMAZON_BUY_MODE must be one of ${BUY_MODES.join(', ')}, got "${env.AMAZON_BUY_MODE}"`)
    }
    buyMode = v as BuyMode
  }

  let parallelChecks = 1
  if (!unset(env.AMAZON_PARALLEL_CHECKS)) {
    const n = Number(env.AMAZON_PARALLEL_CHECKS)
    if (!Number.isInteger(n) || n < 1 || n > 4) {
      throw new Error(`AMAZON_PARALLEL_CHECKS must be a whole number from 1 to 4, got "${env.AMAZON_PARALLEL_CHECKS}"`)
    }
    parallelChecks = n
  }

  let verifyWaitMs = 600000
  if (!unset(env.AMAZON_VERIFY_WAIT_MS)) {
    const n = Number(env.AMAZON_VERIFY_WAIT_MS)
    if (!Number.isInteger(n) || n < 30000) {
      throw new Error(`AMAZON_VERIFY_WAIT_MS must be a whole number >= 30000, got "${env.AMAZON_VERIFY_WAIT_MS}"`)
    }
    verifyWaitMs = n
  }

  return { asins, pollMs, maxItemPrice, dryRun, expectPostal, healthcheckUrl, buyMode, parallelChecks, verifyWaitMs }
}
