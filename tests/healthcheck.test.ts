import { vi, it, expect, beforeEach } from 'vitest'
import axios from 'axios'

vi.mock('axios')

beforeEach(() => {
  vi.resetModules()
  vi.resetAllMocks()
})

it('does nothing when no URL is configured', async () => {
  const { pingHealthcheck } = await import('../src/healthcheck.ts')
  await pingHealthcheck(undefined)
  await pingHealthcheck('')
  expect(vi.mocked(axios.get)).not.toHaveBeenCalled()
})

it('GETs the URL (with suffix) and a timeout', async () => {
  vi.mocked(axios.get).mockResolvedValue({ status: 200 })
  const { pingHealthcheck } = await import('../src/healthcheck.ts')
  await pingHealthcheck('https://hc-ping.com/abc')
  await pingHealthcheck('https://hc-ping.com/abc', '/fail')
  expect(vi.mocked(axios.get).mock.calls[0][0]).toBe('https://hc-ping.com/abc')
  expect(vi.mocked(axios.get).mock.calls[1][0]).toBe('https://hc-ping.com/abc/fail')
  expect(vi.mocked(axios.get).mock.calls[0][1]).toMatchObject({ timeout: expect.any(Number) })
})

it('never throws on network failure', async () => {
  vi.spyOn(console, 'warn').mockImplementation(() => {})
  vi.mocked(axios.get).mockRejectedValue(new Error('ENOTFOUND'))
  const { pingHealthcheck } = await import('../src/healthcheck.ts')
  await expect(pingHealthcheck('https://hc-ping.com/abc')).resolves.toBeUndefined()
})

it('pingEvery pings at most once per interval', async () => {
  vi.mocked(axios.get).mockResolvedValue({ status: 200 })
  const { pingEvery } = await import('../src/healthcheck.ts')
  let now = 1_000_000
  const ping = pingEvery('https://hc-ping.com/abc', 30_000, () => now)
  ping()
  now += 1_000
  ping()
  now += 28_999
  ping()
  expect(vi.mocked(axios.get)).toHaveBeenCalledTimes(1)
  now += 1
  ping()
  expect(vi.mocked(axios.get)).toHaveBeenCalledTimes(2)
})

it('pingEvery does nothing without a URL', async () => {
  const { pingEvery } = await import('../src/healthcheck.ts')
  pingEvery(undefined, 30_000)()
  expect(vi.mocked(axios.get)).not.toHaveBeenCalled()
})
