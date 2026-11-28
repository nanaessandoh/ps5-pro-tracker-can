import cron from 'node-cron'
import { sendAlert } from './notify.ts'

export function scheduleHeartbeat(lastCycleRef: { timestamp: Date | null }): void {
  cron.schedule(
    '0 7 * * *',
    async () => {
      const lastSeen = lastCycleRef.timestamp
        ? lastCycleRef.timestamp.toISOString()
        : 'no cycles yet'

      try {
        await sendAlert(
          {
            retailer: '✅ Tracker Heartbeat',
            inStock: false,
            price: null,
            url: `Last cycle: ${lastSeen}`,
          },
          '✅ PS5 Tracker Alive'
        )
      } catch (err) {
        console.error('Heartbeat sendAlert failed:', err)
      }
    },
    { timezone: 'America/Toronto' }
  )
}
