import { errorSummary } from '../errors.ts'
import 'dotenv/config'
import { parseAmazonConfig } from './config.ts'
import { fileLock, DEFAULT_LOCK_PATH } from './lock.ts'
import { openSession, PROFILE_DIR, type AmazonSession } from './session.ts'
import { attemptPurchase } from './buyer.ts'
import { AmazonWatcher, nextTickDelay } from './watcher.ts'
import { scheduleHeartbeat } from '../heartbeat.ts'
import { sendNotification } from '../notify.ts'
import { createShutdown } from '../shutdown.ts'
import { pingHealthcheck } from '../healthcheck.ts'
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

const watcher = new AmazonWatcher({
  config,
  fetchProduct: asin => session.fetchProduct(asin),
  purchase: asin => attemptPurchase(asin, { driver: session.driver, config, lock }),
  lock,
  notify: sendNotification,
})

const lastTickRef: { timestamp: Date | null } = { timestamp: null }
scheduleHeartbeat(lastTickRef, { summary: now => watcher.summary(now) }, '🛒 Amazon Auto-Buy Alive')

let timer: ReturnType<typeof setTimeout> | null = null
let stopped = false

async function tickLoop(): Promise<void> {
  timer = null
  const started = Date.now()
  try {
    // A tick where every fetch failed checked nothing: no heartbeat time, no healthcheck ping.
    const { ok } = await watcher.tick()
    if (ok) {
      lastTickRef.timestamp = new Date()
      void pingHealthcheck(config.healthcheckUrl)
    }
  } catch (err) {
    console.error('[amazon] tick error:', err)
  }
  if (!stopped) timer = setTimeout(() => void tickLoop(), nextTickDelay(watcher.nextDelayMs(), Date.now() - started))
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
    lockLine,
  ].join('\n'),
  priority: 4,
  tags: ['shopping_cart'],
}).catch(err => console.error('Startup notification failed:', err))

void tickLoop()

const shutdown = createShutdown({
  notify: async reason => {
    await sendNotification({
      title: '🛒 Amazon Auto-Buy Stopped',
      message: `Reason: ${reason}\n\n${watcher.summary(Date.now())}\n\n${formatMemory()}`,
      priority: 4,
      tags: ['stop_sign'],
    })
  },
  cleanup: async () => {
    stopped = true
    if (timer) clearTimeout(timer)
    stopMemoryGuard()
    await session.close()
  },
  exit: code => process.exit(code),
  timeoutMs: 5000,
})

// Planned restart before macOS kills us; launchd KeepAlive starts it again.
// Never mid-tick: a tick may be placing an order.
const stopMemoryGuard = startMemoryGuard({
  ...memoryLimits,
  checkEveryMs: 60_000,
  label: 'Amazon Auto-Buy',
  notify: sendNotification,
  canRestart: () => !watcher.busy(),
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
