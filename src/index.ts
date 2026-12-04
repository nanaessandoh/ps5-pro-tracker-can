import 'dotenv/config'
import { StockOrchestrator } from './checker.ts'
import { closeBrowser } from './browser.ts'
import { scheduleHeartbeat } from './heartbeat.ts'
import { sendNotification } from './notify.ts'
import { CycleStats } from './stats.ts'
import { parseMemoryLimits, parsePollInterval } from './config.ts'
import { formatMemory, startMemoryGuard } from './memory.ts'
import { startStallWatchdog } from './watchdog.ts'
import { createShutdown } from './shutdown.ts'
import { pingHealthcheck } from './healthcheck.ts'
import { bestBuyChecker } from './retailers/bestbuy.ts'
import { walmartChecker } from './retailers/walmart.ts'
import { staplesChecker } from './retailers/staples.ts'
import { ebGamesChecker } from './retailers/ebgames.ts'
import { costcoChecker } from './retailers/costco.ts'

if (!process.env.NTFY_TOPIC) {
  console.error('Error: NTFY_TOPIC env var is not set. Copy .env.example to .env and configure it.')
  process.exit(1)
}

const PRICE_LIMIT = 1200
const STALL_THRESHOLD_MS = 60 * 60 * 1000 // 1 hour
const HEALTHCHECK_PING_URL = process.env.HEALTHCHECK_PING_URL || undefined

let POLL_INTERVAL_MS: number
let MEMORY_LIMITS: ReturnType<typeof parseMemoryLimits>
try {
  POLL_INTERVAL_MS = parsePollInterval(process.env.POLL_INTERVAL_MS)
  MEMORY_LIMITS = parseMemoryLimits(process.env)
} catch (err) {
  console.error(`Error: ${(err as Error).message}`)
  process.exit(1)
}

const checkers = [bestBuyChecker, walmartChecker, staplesChecker, ebGamesChecker, costcoChecker]
const stats = new CycleStats()
const orchestrator = new StockOrchestrator(checkers, PRICE_LIMIT, stats)

const lastCycleRef: { timestamp: Date | null } = { timestamp: null }

scheduleHeartbeat(lastCycleRef, stats)

sendNotification({
  title: '🟢 PS5 Tracker Started',
  message: `Checking ${checkers.length} retailers every ${Math.round(POLL_INTERVAL_MS / 1000)}s`,
  priority: 4,
  tags: ['green_circle'],
}).catch(err => console.error('Startup notification failed:', err))

async function runAndRecord(): Promise<void> {
  console.log(`[${new Date().toISOString()}] Running poll cycle...`)
  const ran = await orchestrator.runCycle()
  if (!ran) {
    console.warn('Previous cycle still running — skipped')
    return
  }
  lastCycleRef.timestamp = new Date()
  // Dead-man's switch: external service alerts if these pings stop.
  void pingHealthcheck(HEALTHCHECK_PING_URL)
}

// First cycle runs immediately without waiting for interval
runAndRecord().catch(err => console.error('Cycle error:', err))

const intervalId = setInterval(() => {
  runAndRecord().catch(err => console.error('Cycle error:', err))
}, POLL_INTERVAL_MS)

// Stall detection: alert if no cycle completes for STALL_THRESHOLD_MS.
const stopWatchdog = startStallWatchdog(lastCycleRef, { thresholdMs: STALL_THRESHOLD_MS, checkEveryMs: 60_000 })

const shutdown = createShutdown({
  notify: async (reason) => {
    await sendNotification({
      title: '🛑 PS5 Tracker Stopped',
      message: `Reason: ${reason}\n\n${stats.summary(Date.now())}\n\n${formatMemory()}`,
      priority: 4,
      tags: ['stop_sign'],
    })
  },
  cleanup: async () => {
    clearInterval(intervalId)
    stopWatchdog()
    stopMemoryGuard()
    await closeBrowser()
  },
  exit: code => process.exit(code),
  timeoutMs: 5000,
})

// Planned restart before the OS or V8 kills us; launchd KeepAlive starts it again.
const stopMemoryGuard = startMemoryGuard({
  ...MEMORY_LIMITS,
  checkEveryMs: 60_000,
  label: 'PS5 Tracker',
  notify: sendNotification,
  restart: reason => { void shutdown(`${reason} — restarting`, 1) },
})

process.on('SIGINT', () => { console.log('\nShutting down...'); void shutdown('SIGINT (Ctrl+C)', 0) })
process.on('SIGTERM', () => { console.log('\nShutting down...'); void shutdown('SIGTERM', 0) })
process.on('SIGHUP', () => { void shutdown('SIGHUP (terminal closed)', 0) })

// Crashes: notify, tell the healthcheck we failed, then exit non-zero.
function onCrash(kind: string, err: unknown): void {
  console.error(`${kind}:`, err)
  const msg = err instanceof Error ? err.message : String(err)
  void pingHealthcheck(HEALTHCHECK_PING_URL, '/fail')
  void shutdown(`crash — ${kind}: ${msg}`.slice(0, 200), 1)
}
process.on('uncaughtException', err => onCrash('uncaughtException', err))
process.on('unhandledRejection', err => onCrash('unhandledRejection', err))
