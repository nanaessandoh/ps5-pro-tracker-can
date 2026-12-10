// One timed purchase attempt on any ASIN, in one buy mode, to compare the modes on a
// cheap in-stock item. Dry run by default: stops at the checkout page, never orders.
// With --live it places a real order (the owner keeps or cancels it).
//
// The Amazon agent must be stopped first (one Chrome profile, one process):
//   launchctl bootout gui/$(id -u)/com.ps5tracker.amazon
//
//   npm run amazon:test-buy -- --asin B0GJGZ278G --mode hybrid --max-price 35
//   npm run amazon:test-buy -- --asin B0GJGZ278G --mode hybrid --max-price 35 --live
//
// Uses its own lock (~/.ps5-amazon-test-lock), deleted at start, so the real one-order
// lock (~/.ps5-amazon-purchased) is never touched.
import 'dotenv/config'
import { rmSync } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { errorSummary } from '../src/errors.ts'
import { sendNotification } from '../src/notify.ts'
import { parseAmazonConfig, type AmazonConfig } from '../src/amazon/config.ts'
import { parseTestArgs, type TestArgs } from '../src/amazon/test-args.ts'
import { fileLock } from '../src/amazon/lock.ts'
import { openSession, type AmazonSession } from '../src/amazon/session.ts'
import { attemptPurchase } from '../src/amazon/buyer.ts'
import { isBuyable, parseProductPage } from '../src/amazon/parse.ts'
import { bankCheckNotification } from '../src/amazon/watcher.ts'

const TEST_LOCK_PATH = join(homedir(), '.ps5-amazon-test-lock')
const LIVE_COUNTDOWN_MS = 5000

let args: TestArgs
let config: AmazonConfig
try {
  args = parseTestArgs(process.argv.slice(2))
  config = {
    ...parseAmazonConfig(process.env),
    asins: [args.asin],
    maxItemPrice: args.maxPrice,
    dryRun: !args.live,
    buyMode: args.mode,
  }
} catch (err) {
  console.error(err instanceof Error ? err.message : String(err))
  process.exit(1)
}
if (args.live && config.expectPostal === null) {
  console.error('--live needs AMAZON_EXPECT_POSTAL in .env: never order to an unchecked address.')
  process.exit(1)
}

rmSync(TEST_LOCK_PATH, { force: true })
const lock = fileLock(TEST_LOCK_PATH)

if (args.live) {
  console.log(`LIVE: will place a real order for ${args.asin} up to $${args.maxPrice} in 5 s (Ctrl+C to cancel)`)
  await new Promise(resolve => setTimeout(resolve, LIVE_COUNTDOWN_MS))
} else {
  console.log(`Dry run for ${args.asin} (${args.mode}): stops at checkout, never orders.`)
}

let session: AmazonSession
try {
  session = await openSession()
} catch (err) {
  console.error(`Could not open the Amazon Chrome profile: ${errorSummary(err)}`)
  console.error('Stop the Amazon agent first: launchctl bootout gui/$(id -u)/com.ps5tracker.amazon')
  process.exit(1)
}
process.on('SIGINT', () => {
  void session.close().finally(() => process.exit(130))
})

function onBankCheck(asin: string): void {
  console.log(`Bank check for ${asin}: enter the PIN from your banking app in the Chrome window.`)
  sendNotification(bankCheckNotification(asin)).catch(err => console.error('Bank-check notification failed:', errorSummary(err)))
}

let exitCode = 1
try {
  // Like the agent at startup: Chrome waits on amazon.ca, outside the timing.
  await session.park(args.asin)

  const started = Date.now()
  const html = await session.fetchProduct(args.asin)
  console.log(`check: ${Date.now() - started} ms, ${Math.round(html.length / 1024)} KB`)
  const state = parseProductPage(html)
  if (!isBuyable(state, args.asin, args.maxPrice)) {
    console.error(`Not buyable: ${JSON.stringify(state)}`)
  } else {
    const outcome = await attemptPurchase(args.asin, html, { driver: session.driver, config, lock, onBankCheck })
    console.log(`outcome: ${JSON.stringify(outcome)}`)
    console.log(`total: ${Date.now() - started} ms from check start`)
    if (outcome.kind === 'ordered' || outcome.kind === 'dryRun') exitCode = 0
  }
} catch (err) {
  console.error(`Test buy failed: ${errorSummary(err)}`)
} finally {
  await session.close().catch(() => {})
}
process.exit(exitCode)
