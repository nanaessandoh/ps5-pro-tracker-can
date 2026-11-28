import { vi, it, expect } from 'vitest'
import { createShutdown } from '../src/shutdown.ts'

function deps(overrides: Partial<Parameters<typeof createShutdown>[0]> = {}) {
  return {
    notify: vi.fn().mockResolvedValue(undefined),
    cleanup: vi.fn().mockResolvedValue(undefined),
    exit: vi.fn(),
    timeoutMs: 50,
    ...overrides,
  }
}

it('notifies with the reason, cleans up, then exits with the code', async () => {
  const d = deps()
  const shutdown = createShutdown(d)
  await shutdown('SIGINT (Ctrl+C)', 0)
  expect(d.notify).toHaveBeenCalledWith('SIGINT (Ctrl+C)')
  expect(d.cleanup).toHaveBeenCalledOnce()
  expect(d.exit).toHaveBeenCalledWith(0)
  expect(vi.mocked(d.notify).mock.invocationCallOrder[0]).toBeLessThan(vi.mocked(d.exit).mock.invocationCallOrder[0])
})

it('is idempotent — a second signal does not notify twice', async () => {
  const d = deps()
  const shutdown = createShutdown(d)
  await Promise.all([shutdown('SIGINT', 0), shutdown('SIGINT', 0)])
  expect(d.notify).toHaveBeenCalledOnce()
  expect(d.exit).toHaveBeenCalledOnce()
})

it('still exits if notify hangs', async () => {
  const d = deps({ notify: vi.fn(() => new Promise<void>(() => {})) })
  await createShutdown(d)('SIGTERM', 0)
  expect(d.exit).toHaveBeenCalledWith(0)
})

it('still exits if notify or cleanup throws', async () => {
  vi.spyOn(console, 'error').mockImplementation(() => {})
  const d = deps({
    notify: vi.fn().mockRejectedValue(new Error('offline')),
    cleanup: vi.fn().mockRejectedValue(new Error('browser gone')),
  })
  await createShutdown(d)('crash', 1)
  expect(d.exit).toHaveBeenCalledWith(1)
})

it('still exits if cleanup hangs', async () => {
  const d = deps({ cleanup: vi.fn(() => new Promise<void>(() => {})) })
  await createShutdown(d)('SIGTERM', 0)
  expect(d.exit).toHaveBeenCalledWith(0)
})
