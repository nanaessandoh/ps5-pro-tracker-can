import { vi, it, expect, beforeEach } from 'vitest'

vi.mock('node-cron')
vi.mock('../src/notify.ts')

beforeEach(() => {
  vi.resetModules()
  vi.resetAllMocks()
})

async function fireHeartbeat(ref: { timestamp: Date | null }, stats?: { summary: (now: number) => string }, title?: string) {
  const cron = await import('node-cron')
  const { scheduleHeartbeat } = await import('../src/heartbeat.ts')
  scheduleHeartbeat(ref, stats, title)
  const callback = vi.mocked(cron.schedule).mock.calls[0][1] as () => Promise<void>
  await callback()
}

it('schedules a cron job at 7AM America/Toronto', async () => {
  const cron = await import('node-cron')
  const { scheduleHeartbeat } = await import('../src/heartbeat.ts')
  scheduleHeartbeat({ timestamp: null })
  expect(vi.mocked(cron.schedule)).toHaveBeenCalledWith(
    '0 7 * * *',
    expect.any(Function),
    expect.objectContaining({ timezone: 'America/Toronto' })
  )
})

it('sends a non-urgent notification with last cycle time and the 24h summary', async () => {
  const { sendNotification } = await import('../src/notify.ts')
  const summary = vi.fn().mockReturnValue('Last 24h: 1440 cycles, avg 5.2s\nNo stock seen')
  await fireHeartbeat({ timestamp: new Date('2026-11-28T10:00:00Z') }, { summary })
  expect(summary).toHaveBeenCalledWith(expect.any(Number))
  const n = vi.mocked(sendNotification).mock.calls[0][0]
  expect(n.title).toBe('✅ PS5 Tracker Alive')
  expect(n.message).toContain('Last cycle: 2026-11-28T10:00:00')
  expect(n.message).toContain('Last 24h: 1440 cycles, avg 5.2s')
  expect(n.message).toContain('No stock seen')
  expect(n.priority).toBe(4) // ntfy low (≤3) is silent on Android
})

it('still sends when no stats are provided and no cycles have run', async () => {
  const { sendNotification } = await import('../src/notify.ts')
  await fireHeartbeat({ timestamp: null })
  expect(vi.mocked(sendNotification).mock.calls[0][0].message).toContain('no cycles yet')
})

it('does not throw when sending fails', async () => {
  const { sendNotification } = await import('../src/notify.ts')
  vi.spyOn(console, 'error').mockImplementation(() => {})
  vi.mocked(sendNotification).mockRejectedValue(new Error('offline'))
  await expect(fireHeartbeat({ timestamp: null })).resolves.toBeUndefined()
})

it('uses a custom title when given', async () => {
  const { sendNotification } = await import('../src/notify.ts')
  await fireHeartbeat({ timestamp: null }, undefined, '🛒 Amazon Auto-Buy Alive')
  expect(sendNotification).toHaveBeenCalledWith(expect.objectContaining({ title: '🛒 Amazon Auto-Buy Alive' }))
})

it('includes process memory in the report', async () => {
  const { sendNotification } = await import('../src/notify.ts')
  await fireHeartbeat({ timestamp: null })
  expect(vi.mocked(sendNotification).mock.calls[0][0].message).toMatch(/Memory: rss \d+ MB, heap \d+ MB, buffers \d+ MB/)
})
