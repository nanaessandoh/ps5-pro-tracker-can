import { vi, it, expect, beforeEach } from 'vitest'

vi.mock('node-cron')
vi.mock('../src/notify.ts')

beforeEach(() => {
  vi.resetModules()
  vi.resetAllMocks()
})

it('schedules a cron job with timezone America/Toronto', async () => {
  const cron = await import('node-cron')
  const { scheduleHeartbeat } = await import('../src/heartbeat.ts')
  scheduleHeartbeat({ timestamp: null })
  expect(vi.mocked(cron.schedule)).toHaveBeenCalledWith(
    '0 7 * * *',
    expect.any(Function),
    expect.objectContaining({ timezone: 'America/Toronto' })
  )
})

it('heartbeat callback calls sendAlert with inStock:false and heartbeat message', async () => {
  const { sendAlert } = await import('../src/notify.ts')
  const cron = await import('node-cron')
  const { scheduleHeartbeat } = await import('../src/heartbeat.ts')
  const ref = { timestamp: new Date('2026-11-28T10:00:00Z') }
  scheduleHeartbeat(ref)
  const callback = vi.mocked(cron.schedule).mock.calls[0][1] as () => void
  callback()
  expect(vi.mocked(sendAlert)).toHaveBeenCalledWith(
    expect.objectContaining({
      retailer: '✅ Tracker Heartbeat',
      inStock: false,
      url: expect.stringContaining('2026-11-28T10:00:00'),
    }),
    '✅ PS5 Tracker Alive'
  )
})
