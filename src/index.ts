import 'dotenv/config'
import { StockOrchestrator } from './checker.ts'
import { closeBrowser } from './browser.ts'
import { scheduleHeartbeat } from './heartbeat.ts'
import { sendAlert } from './notify.ts'
import { bestBuyChecker } from './retailers/bestbuy.ts'
import { walmartChecker } from './retailers/walmart.ts'
import { staplesChecker } from './retailers/staples.ts'
import { ebGamesChecker } from './retailers/ebgames.ts'
import { amazonChecker } from './retailers/amazon.ts'
import { costcoChecker } from './retailers/costco.ts'

if (!process.env.NTFY_TOPIC) {
  console.error('Error: NTFY_TOPIC env var is not set. Copy .env.example to .env and configure it.')
  process.exit(1)
}

const PRICE_LIMIT = 1200
const POLL_INTERVAL_MS = parseInt(process.env.POLL_INTERVAL_MS ?? '60000', 10)

const checkers = [bestBuyChecker, walmartChecker, staplesChecker, ebGamesChecker, amazonChecker, costcoChecker]
const orchestrator = new StockOrchestrator(checkers, PRICE_LIMIT)

const lastCycleRef: { timestamp: Date | null } = { timestamp: null }

scheduleHeartbeat(lastCycleRef)

sendAlert(
  { retailer: '🟢 Tracker Started', inStock: false, price: null, url: '' },
  '🟢 PS5 Tracker Started'
).catch(err => console.error('Startup notification failed:', err))

async function runAndRecord(): Promise<void> {
  console.log(`[${new Date().toISOString()}] Running poll cycle...`)
  await orchestrator.runCycle()
  lastCycleRef.timestamp = new Date()
}

// First cycle runs immediately without waiting for interval
runAndRecord().catch(err => console.error('Cycle error:', err))

const intervalId = setInterval(() => {
  runAndRecord().catch(err => console.error('Cycle error:', err))
}, POLL_INTERVAL_MS)

async function shutdown(): Promise<void> {
  console.log('\nShutting down...')
  clearInterval(intervalId)
  await Promise.race([closeBrowser(), new Promise(r => setTimeout(r, 3000))])
  process.exit(0)
}

process.on('SIGINT', () => { shutdown().catch(console.error) })
process.on('SIGTERM', () => { shutdown().catch(console.error) })
