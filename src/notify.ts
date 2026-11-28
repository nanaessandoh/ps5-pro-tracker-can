import axios from 'axios'
import type { StockResult } from './types.ts'

// Publish as JSON to the ntfy root URL. Header-based publishing can't carry
// UTF-8 (emoji in Title get stripped), and JSON lets us omit `click` when
// there is no real URL (heartbeat / startup messages).
export async function sendAlert(result: StockResult, title = '🚨 PS5 Pro IN STOCK'): Promise<void> {
  if (!process.env.NTFY_TOPIC) {
    throw new Error('NTFY_TOPIC env var not set')
  }

  const priceDisplay = result.price !== null ? ` — $${result.price}` : ''
  const message = `${result.retailer}${priceDisplay}\n${result.url}`.trim()

  const payload: Record<string, unknown> = {
    topic: process.env.NTFY_TOPIC,
    title,
    message,
    priority: 5,
    tags: ['rotating_light'],
  }
  if (/^https?:\/\//.test(result.url)) payload.click = result.url

  await axios.post('https://ntfy.sh/', payload, { timeout: 10000 })
}
