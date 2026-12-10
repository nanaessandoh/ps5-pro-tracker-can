import { errorSummary } from '../errors.ts'
import 'dotenv/config'
import { parseAmazonConfig } from './config.ts'
import { fileLock, DEFAULT_LOCK_PATH } from './lock.ts'
import { openSession, PROFILE_DIR, type AmazonSession } from './session.ts'
import { attemptPurchase } from './buyer.ts'
import { AmazonWatcher, bankCheckNotification } from './watcher.ts'
import { startTicker } from './ticker.ts'
import { scheduleHeartbeat } from '../heartbeat.ts'
import { sendNotification } from '../notify.ts'
import { createShutdown } from '../shutdown.ts'
import { pingEvery, pingHealthcheck } from '../healthcheck.ts'
import { parseMemoryLimits } from '../config.ts'
import { formatMemory, startMemoryGuard } from '../memory.ts'

if (!process.env.NTFY_TOPIC) {
  console.error('Error: NTFY_TOPIC env var is not set. Copy .env.example to .env and configure it.')
  process.exit(1)
}

let config: ReturnType<typeof parseAmazonConfig>
let memoryLimits: ReturnType<typeof parseMemoryLimits>
try {
  config = parseAmazonConfig(process.env)
  memoryLimits = parseMemoryLimits(process.env)
} catch (err) {
  console.error(`Error: ${errorSummary(err)}`)
  process.exit(1)
}

const lock = fileLock(DEFAULT_LOCK_PATH)

let session: AmazonSession
try {
  session = await openSession()
} catch (err) {
  console.error(
    `Error: could not open the Amazon browser session: ${errorSummary(err)}\n` +
      `Only one process can use ${PROFILE_DIR} at a time. Close any other Chrome window or ` +
      'process using that profile (including a running `npm run amazon` or `npm run amazon:login`) and retry.',
  )
  process.exit(1)
}
// Hybrid posts Buy Now from the Chrome page, which must already be on amazon.ca.
await session.park(config.asins[0])

// Not awaited: the purchase keeps waiting for the confirmation while ntfy sends.
function onBankCheck(asin: string): void {
  sendNotification(bankCheckNotification(asin)).catch(err => console.error('Bank-check notification failed:', errorSummary(err)))
}

const watcher = new AmazonWatcher({
  config,
  fetchProduct: asin => session.fetchProduct(asin),
  purchase: (asin, html) => attemptPurchase(asin, html, { driver: session.driver, config, lock, onBankCheck }),
  lock,
  notify: sendNotification,
})

const lastTickRef: { timestamp: Date | null } = { timestamp: null }
scheduleHeartbeat(lastTickRef, { summary: now => watcher.summary(now) }, '🛒 Amazon Auto-Buy Alive')

// Checks run up to several times a second; the dead-man's switch needs far fewer pings.
const HEALTHCHECK_EVERY_MS = 30_000
const pingAlive = pingEvery(config.healthcheckUrl, HEALTHCHECK_EVERY_MS)

// A tick where every fetch failed checked nothing: no heartbeat time, no healthcheck ping.
async function tick(): Promise<void> {
  const { ok } = await watcher.tick()
  if (ok) {
    lastTickRef.timestamp = new Date()
    pingAlive()
  }
}

const held = lock.read()
const lockLine = held === null
  ? 'Lock: none'
  : `Lock: ${held.state} (asin ${held.asin}, order ${held.orderId ?? 'unknown'}). Buying is disabled until ~/.ps5-amazon-purchased is removed.`

sendNotification({
  title: '🛒 Amazon Auto-Buy Started',
  message: [
    `Mode: ${config.dryRun ? 'DRY RUN' : 'ARMED'}`,
    `ASINs: ${config.asins.join(', ')}`,
    `Interval: ${Math.round(config.pollMs / 1000)}s`,
    `Buy mode: ${config.buyMode}`,
    `Parallel checks: ${config.parallelChecks}`,
    lockLine,
  ].join('\n'),
  priority: 4,
  tags: ['shopping_cart'],
}).catch(err => console.error('Startup notification failed:', err))

// Up to AMAZON_PARALLEL_CHECKS checks in flight, started nextDelayMs() apart.
const ticker = startTicker({ tick, maxInFlight: config.parallelChecks, delayMs: () => watcher.nextDelayMs() })

const shutdownProcess = createShutdown({
  notify: async reason => {
    await sendNotification({
      title: '🛒 Amazon Auto-Buy Stopped',
      message: `Reason: ${reason}\n\n${watcher.summary(Date.now())}\n\n${formatMemory()}`,
      priority: 4,
      tags: ['stop_sign'],
    })
  },
  cleanup: async () => {
    ticker.stop()
    stopMemoryGuard()
    await session.close()
  },
  exit: code => process.exit(code),
  timeoutMs: 5000,
})

// Every shutdown stops the watcher first: a check in flight must not start a
// purchase while the notification goes out and Chrome closes.
function shutdown(reason: string, code: number): Promise<void> {
  watcher.stop()
  return shutdownProcess(reason, code)
}

// Planned restart before macOS kills us; launchd KeepAlive starts it again.
// Never mid-purchase. A check in flight is cut short: with parallel checks one
// almost always is, so waiting for none would never restart.
const stopMemoryGuard = startMemoryGuard({
  ...memoryLimits,
  checkEveryMs: 60_000,
  label: 'Amazon Auto-Buy',
  notify: sendNotification,
  canRestart: () => !watcher.purchasing(),
  restart: reason => { void shutdown(`${reason} — restarting`, 1) },
})

// A closed browser window or crashed browser cannot buy anything: stop loudly.
session.onClose(() => { void shutdown('browser closed', 1) })

process.on('SIGINT', () => { console.log('\nShutting down...'); void shutdown('SIGINT (Ctrl+C)', 0) })
process.on('SIGTERM', () => { console.log('\nShutting down...'); void shutdown('SIGTERM', 0) })
process.on('SIGHUP', () => { void shutdown('SIGHUP (terminal closed)', 0) })

function onCrash(kind: string, err: unknown): void {
  console.error(`${kind}:`, err)
  const msg = errorSummary(err)
  void pingHealthcheck(config.healthcheckUrl, '/fail')
  void shutdown(`crash — ${kind}: ${msg}`.slice(0, 200), 1)
}
process.on('uncaughtException', err => onCrash('uncaughtException', err))
process.on('unhandledRejection', err => onCrash('unhandledRejection', err))
