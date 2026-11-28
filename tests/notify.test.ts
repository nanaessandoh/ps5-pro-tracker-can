import { vi, it, expect, beforeEach } from 'vitest'
import axios from 'axios'

vi.mock('axios')

beforeEach(() => {
  vi.resetModules()
  vi.resetAllMocks()
})

it('throws if NTFY_TOPIC env var is not set', async () => {
  delete process.env.NTFY_TOPIC
  const { sendAlert } = await import('../src/notify.ts')
  await expect(
    sendAlert({ retailer: 'Test', inStock: true, price: 749, url: 'https://example.com' })
  ).rejects.toThrow('NTFY_TOPIC')
})

it('POSTs to ntfy.sh with correct headers and body', async () => {
  process.env.NTFY_TOPIC = 'test-topic'
  vi.mocked(axios.post).mockResolvedValue({ status: 200 })
  const { sendAlert } = await import('../src/notify.ts')
  await sendAlert({ retailer: 'Best Buy CA', inStock: true, price: 749.99, url: 'https://bestbuy.ca/product' })
  expect(vi.mocked(axios.post)).toHaveBeenCalledWith(
    'https://ntfy.sh/test-topic',
    expect.stringContaining('Best Buy CA'),
    expect.objectContaining({
      headers: expect.objectContaining({
        Title: '🚨 PS5 Pro IN STOCK',
        Priority: 'max',
      })
    })
  )
})

it('includes price and URL in notification body', async () => {
  process.env.NTFY_TOPIC = 'test-topic'
  vi.mocked(axios.post).mockResolvedValue({ status: 200 })
  const { sendAlert } = await import('../src/notify.ts')
  await sendAlert({ retailer: 'Best Buy CA', inStock: true, price: 749.99, url: 'https://bestbuy.ca/product' })
  const body = vi.mocked(axios.post).mock.calls[0][1] as string
  expect(body).toContain('749.99')
  expect(body).toContain('https://bestbuy.ca/product')
})

it('body does not contain $null when price is null (heartbeat case)', async () => {
  process.env.NTFY_TOPIC = 'test-topic'
  vi.mocked(axios.post).mockResolvedValue({ status: 200 })
  const { sendAlert } = await import('../src/notify.ts')
  await sendAlert({ retailer: '✅ Tracker Heartbeat', inStock: false, price: null, url: 'Last cycle: 2026-11-28T10:00:00Z' })
  const body = vi.mocked(axios.post).mock.calls[0][1] as string
  expect(body).not.toContain('$null')
  expect(body).toContain('Last cycle:')
})
