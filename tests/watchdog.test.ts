import { vi, it, expect, beforeEach, afterEach } from 'vitest'

vi.mock('../src/notify.ts')

const HOUR = 60 * 60 * 1000
const MIN = 60 * 1000

beforeEach(() => {
  vi.resetModules()
  vi.resetAllMocks()
  vi.useFakeTimers()
  vi.setSystemTime(new Date('2026-11-28T10:00:00Z'))
})

afterEach(() => {
  vi.useRealTimers()
})

it('alerts once when no cycle has completed for over the threshold', async () => {
  const { sendAlert } = await import('../src/notify.ts')
  const { startStallWatchdog } = await import('../src/watchdog.ts')
  const ref = { timestamp: new Date() }
  const stop = startStallWatchdog(ref, { thresholdMs: HOUR, checkEveryMs: MIN })

  await vi.advanceTimersByTimeAsync(HOUR - MIN)
  expect(vi.mocked(sendAlert)).not.toHaveBeenCalled()

  await vi.advanceTimersByTimeAsync(2 * MIN)
  expect(vi.mocked(sendAlert)).toHaveBeenCalledOnce()
  expect(vi.mocked(sendAlert).mock.calls[0][1]).toContain('Stalled')

  await vi.advanceTimersByTimeAsync(HOUR) // still stalled → no repeat spam
  expect(vi.mocked(sendAlert)).toHaveBeenCalledOnce()
  stop()
})

it('uses start time when no cycle has ever completed', async () => {
  const { sendAlert } = await import('../src/notify.ts')
  const { startStallWatchdog } = await import('../src/watchdog.ts')
  const ref: { timestamp: Date | null } = { timestamp: null }
  const stop = startStallWatchdog(ref, { thresholdMs: HOUR, checkEveryMs: MIN })
  await vi.advanceTimersByTimeAsync(HOUR + MIN)
  expect(vi.mocked(sendAlert)).toHaveBeenCalledOnce()
  stop()
})

it('sends a recovery notice when cycles resume, then can alert again', async () => {
  const { sendAlert } = await import('../src/notify.ts')
  const { startStallWatchdog } = await import('../src/watchdog.ts')
  const ref = { timestamp: new Date() }
  const stop = startStallWatchdog(ref, { thresholdMs: HOUR, checkEveryMs: MIN })

  await vi.advanceTimersByTimeAsync(HOUR + MIN) // stall alert
  ref.timestamp = new Date()                     // cycle completes
  await vi.advanceTimersByTimeAsync(MIN)         // recovery
  expect(vi.mocked(sendAlert)).toHaveBeenCalledTimes(2)
  expect(vi.mocked(sendAlert).mock.calls[1][1]).toContain('Recovered')

  await vi.advanceTimersByTimeAsync(HOUR + MIN) // stalls again
  expect(vi.mocked(sendAlert)).toHaveBeenCalledTimes(3)
  stop()
})

it('stays quiet while cycles keep completing', async () => {
  const { sendAlert } = await import('../src/notify.ts')
  const { startStallWatchdog } = await import('../src/watchdog.ts')
  const ref = { timestamp: new Date() }
  const stop = startStallWatchdog(ref, { thresholdMs: HOUR, checkEveryMs: MIN })
  for (let i = 0; i < 180; i++) {
    await vi.advanceTimersByTimeAsync(MIN)
    ref.timestamp = new Date()
  }
  expect(vi.mocked(sendAlert)).not.toHaveBeenCalled()
  stop()
})

it('retries the stall alert next check if sending failed', async () => {
  const { sendAlert } = await import('../src/notify.ts')
  vi.spyOn(console, 'error').mockImplementation(() => {})
  vi.mocked(sendAlert).mockRejectedValueOnce(new Error('offline')).mockResolvedValue(undefined)
  const { startStallWatchdog } = await import('../src/watchdog.ts')
  const ref = { timestamp: new Date() }
  const stop = startStallWatchdog(ref, { thresholdMs: HOUR, checkEveryMs: MIN })
  await vi.advanceTimersByTimeAsync(HOUR + MIN)
  await vi.advanceTimersByTimeAsync(MIN)
  expect(vi.mocked(sendAlert)).toHaveBeenCalledTimes(2)
  await vi.advanceTimersByTimeAsync(MIN)
  expect(vi.mocked(sendAlert)).toHaveBeenCalledTimes(2)
  stop()
})
