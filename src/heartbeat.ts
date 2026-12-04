import cron from 'node-cron'
import { formatMemory } from './memory.ts'
import { sendNotification } from './notify.ts'

/** Daily 7AM (Toronto) liveness message with a summary of the last 24h. */
export function scheduleHeartbeat(
  lastCycleRef: { timestamp: Date | null },
  stats?: { summary: (now: number) => string },
  title = '✅ PS5 Tracker Alive',
): void {
  cron.schedule(
    '0 7 * * *',
    async () => {
      const lastSeen = lastCycleRef.timestamp
        ? lastCycleRef.timestamp.toISOString()
        : 'no cycles yet'

      const lines = [`Last cycle: ${lastSeen}`]
      if (stats) lines.push('', stats.summary(Date.now()))
      lines.push('', formatMemory())

      try {
        await sendNotification({
          title,
          message: lines.join('\n'),
          priority: 4,
          tags: ['white_check_mark'],
        })
      } catch (err) {
        console.error('Heartbeat notification failed:', err)
      }
    },
    { timezone: 'America/Toronto' }
  )
}
