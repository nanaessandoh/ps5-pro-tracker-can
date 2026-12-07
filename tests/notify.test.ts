import { vi, it, expect, beforeEach } from 'vitest'
import axios from 'axios'

vi.mock('axios')

// Published as JSON to the ntfy root URL (not headers) so UTF-8 titles
// such as emoji survive — HTTP headers are Latin-1 only.

beforeEach(() => {
  vi.resetModules()
  vi.resetAllMocks()
})

function lastPayload() {
  return vi.mocked(axios.post).mock.calls[0][1] as Record<string, unknown>
}

it('throws if NTFY_TOPIC env var is not set', async () => {
  delete process.env.NTFY_TOPIC
  const { sendAlert } = await import('../src/notify.ts')
  await expect(
    sendAlert({ retailer: 'Test', inStock: true, price: 749, url: 'https://example.com' })
  ).rejects.toThrow('NTFY_TOPIC')
})

it('POSTs JSON to the ntfy root URL with topic, title and max priority', async () => {
  process.env.NTFY_TOPIC = 'test-topic'
  vi.mocked(axios.post).mockResolvedValue({ status: 200 })
  const { sendAlert } = await import('../src/notify.ts')
  await sendAlert({ retailer: 'Best Buy CA', inStock: true, price: 749.99, url: 'https://bestbuy.ca/product' })
  expect(vi.mocked(axios.post)).toHaveBeenCalledWith(
    'https://ntfy.sh/',
    expect.objectContaining({
      topic: 'test-topic',
      title: '🚨 PS5 Pro IN STOCK',
      priority: 5,
      tags: ['rotating_light'],
      click: 'https://bestbuy.ca/product',
    }),
    expect.anything(),
  )
})

it('keeps emoji in the title (no header encoding)', async () => {
  process.env.NTFY_TOPIC = 'test-topic'
  vi.mocked(axios.post).mockResolvedValue({ status: 200 })
  const { sendAlert } = await import('../src/notify.ts')
  await sendAlert({ retailer: 'X', inStock: true, price: 1, url: 'https://x.ca' }, '✅ PS5 Tracker Alive')
  expect(lastPayload().title).toBe('✅ PS5 Tracker Alive')
  const config = vi.mocked(axios.post).mock.calls[0][2] as { headers?: Record<string, string> }
  expect(config.headers?.Title).toBeUndefined()
})

it('includes retailer, price and URL in the message', async () => {
  process.env.NTFY_TOPIC = 'test-topic'
  vi.mocked(axios.post).mockResolvedValue({ status: 200 })
  const { sendAlert } = await import('../src/notify.ts')
  await sendAlert({ retailer: 'Best Buy CA', inStock: true, price: 749.99, url: 'https://bestbuy.ca/product' })
  const message = lastPayload().message as string
  expect(message).toContain('Best Buy CA')
  expect(message).toContain('749.99')
  expect(message).toContain('https://bestbuy.ca/product')
})

it('puts the result detail (e.g. store pickup) between the price and the URL', async () => {
  process.env.NTFY_TOPIC = 'test-topic'
  vi.mocked(axios.post).mockResolvedValue({ status: 200 })
  const { sendAlert } = await import('../src/notify.ts')
  await sendAlert({ retailer: 'Best Buy CA', inStock: true, price: 1049.99, url: 'https://bestbuy.ca/product', detail: 'Pickup: Kanata (3)' })
  expect(lastPayload().message).toBe('Best Buy CA — $1049.99\nPickup: Kanata (3)\nhttps://bestbuy.ca/product')
})

it('message does not contain $null when price is null (heartbeat case)', async () => {
  process.env.NTFY_TOPIC = 'test-topic'
  vi.mocked(axios.post).mockResolvedValue({ status: 200 })
  const { sendAlert } = await import('../src/notify.ts')
  await sendAlert({ retailer: '✅ Tracker Heartbeat', inStock: false, price: null, url: 'Last cycle: 2026-11-28T10:00:00Z' })
  const message = lastPayload().message as string
  expect(message).not.toContain('$null')
  expect(message).toContain('Last cycle:')
})

it.each(['', 'Last cycle: 2026-11-28T10:00:00Z'])('omits click when url %j is not an http(s) URL', async (url) => {
  process.env.NTFY_TOPIC = 'test-topic'
  vi.mocked(axios.post).mockResolvedValue({ status: 200 })
  const { sendAlert } = await import('../src/notify.ts')
  await sendAlert({ retailer: 'Heartbeat', inStock: false, price: null, url })
  expect(lastPayload()).not.toHaveProperty('click')
})

it('sets a request timeout on the ntfy POST', async () => {
  process.env.NTFY_TOPIC = 'test-topic'
  vi.mocked(axios.post).mockResolvedValue({ status: 200 })
  const { sendAlert } = await import('../src/notify.ts')
  await sendAlert({ retailer: 'X', inStock: true, price: 1, url: 'https://x.ca' })
  expect(vi.mocked(axios.post).mock.calls[0][2]).toMatchObject({ timeout: expect.any(Number) })
})

it('sendNotification publishes title/message with given priority and tags, default 4 (high: Android plays sound)', async () => {
  process.env.NTFY_TOPIC = 'test-topic'
  vi.mocked(axios.post).mockResolvedValue({ status: 200 })
  const { sendNotification } = await import('../src/notify.ts')
  await sendNotification({ title: '✅ PS5 Tracker Alive', message: 'Last 24h: 1440 cycles', tags: ['white_check_mark'] })
  expect(lastPayload()).toEqual({
    topic: 'test-topic',
    title: '✅ PS5 Tracker Alive',
    message: 'Last 24h: 1440 cycles',
    priority: 4,
    tags: ['white_check_mark'],
  })
})

it('sendNotification throws if NTFY_TOPIC is not set', async () => {
  delete process.env.NTFY_TOPIC
  const { sendNotification } = await import('../src/notify.ts')
  await expect(sendNotification({ title: 't', message: 'm' })).rejects.toThrow('NTFY_TOPIC')
})
