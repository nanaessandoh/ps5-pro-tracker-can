import { describe, it, expect } from 'vitest'
import { parseAmazonConfig } from '../../src/amazon/config.ts'

describe('parseAmazonConfig', () => {
  it('defaults', () =>
    expect(parseAmazonConfig({})).toEqual({
      asins: ['B0DGYL8TDZ', 'B0FTMY4YZ2'],
      pollMs: 10000,
      maxItemPrice: 1200,
      dryRun: true,
      expectPostal: null,
      healthcheckUrl: undefined,
    }))

  it.each(['true', 'False', '0', 'no', ''])('dry run unless exactly "false" (%s)', (v) =>
    expect(parseAmazonConfig({ AMAZON_DRY_RUN: v, AMAZON_EXPECT_POSTAL: 'K1A 0B1' }).dryRun).toBe(true))

  it('armed requires postal', () =>
    expect(() => parseAmazonConfig({ AMAZON_DRY_RUN: 'false' })).toThrow(/AMAZON_EXPECT_POSTAL/))

  it('armed with postal', () =>
    expect(parseAmazonConfig({ AMAZON_DRY_RUN: 'false', AMAZON_EXPECT_POSTAL: 'k1a 0b1' })).toMatchObject({
      dryRun: false,
      expectPostal: 'K1A0B1',
    }))

  it('rejects a negative poll', () =>
    expect(() => parseAmazonConfig({ AMAZON_POLL_MS: '-1' })).toThrow(/AMAZON_POLL_MS/))

  // 0 = no wait: the next check starts as soon as the last one finishes.
  it('accepts poll 0 (no delay between checks)', () =>
    expect(parseAmazonConfig({ AMAZON_POLL_MS: '0' }).pollMs).toBe(0))

  it.each(['5000.5', 'abc'])('rejects non-whole poll (%s)', (v) =>
    expect(() => parseAmazonConfig({ AMAZON_POLL_MS: v })).toThrow(/AMAZON_POLL_MS/))

  it('accepts poll 5000', () => expect(parseAmazonConfig({ AMAZON_POLL_MS: '5000' }).pollMs).toBe(5000))

  it('rejects bad ASIN', () =>
    expect(() => parseAmazonConfig({ AMAZON_ASINS: 'B0DGYL8TDZ,abc' })).toThrow(/AMAZON_ASINS/))

  it('trims ASINs and rejects empty entries', () => {
    expect(parseAmazonConfig({ AMAZON_ASINS: ' B0DGYL8TDZ , B0FTMY4YZ2 ' }).asins).toEqual(['B0DGYL8TDZ', 'B0FTMY4YZ2'])
    expect(() => parseAmazonConfig({ AMAZON_ASINS: 'B0DGYL8TDZ,' })).toThrow(/AMAZON_ASINS/)
  })

  it.each(['abc', '0', '-5'])('rejects bad max price (%s)', (v) =>
    expect(() => parseAmazonConfig({ AMAZON_MAX_ITEM_PRICE: v })).toThrow(/AMAZON_MAX_ITEM_PRICE/))

  it('parses max price', () =>
    expect(parseAmazonConfig({ AMAZON_MAX_ITEM_PRICE: '999.99' }).maxItemPrice).toBe(999.99))

  it('healthcheck url: empty is undefined, set is passed through', () => {
    expect(parseAmazonConfig({ AMAZON_HEALTHCHECK_PING_URL: '' }).healthcheckUrl).toBeUndefined()
    expect(parseAmazonConfig({ AMAZON_HEALTHCHECK_PING_URL: 'https://hc-ping.com/x' }).healthcheckUrl).toBe(
      'https://hc-ping.com/x',
    )
  })
})
