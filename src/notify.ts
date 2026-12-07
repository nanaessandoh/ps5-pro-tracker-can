import axios from 'axios'
import type { StockResult } from './types.ts'

export interface Notification {
  title: string
  message: string
  /** ntfy priority 1 (min) – 5 (max). Default 4 (high): Android delivers ≤3 silently. */
  priority?: 1 | 2 | 3 | 4 | 5
  tags?: string[]
  /** Opened on tap; only sent when it is an http(s) URL. */
  click?: string
}

// Publish as JSON to the ntfy root URL. Header-based publishing can't carry
// UTF-8 (emoji in Title get stripped), and JSON lets us omit `click` when
// there is no real URL.
export async function sendNotification({ title, message, priority = 4, tags, click }: Notification): Promise<void> {
  if (!process.env.NTFY_TOPIC) {
    throw new Error('NTFY_TOPIC env var not set')
  }

  const payload: Record<string, unknown> = { topic: process.env.NTFY_TOPIC, title, message, priority }
  if (tags?.length) payload.tags = tags
  if (click && /^https?:\/\//.test(click)) payload.click = click

  await axios.post('https://ntfy.sh/', payload, { timeout: 10000 })
}

/** Stock alert: max priority + siren tag. Use sendNotification for status messages. */
export async function sendAlert(result: StockResult, title = '🚨 PS5 Pro IN STOCK'): Promise<void> {
  const priceDisplay = result.price !== null ? ` — $${result.price}` : ''
  const detail = result.detail ? `\n${result.detail}` : ''
  const message = `${result.retailer}${priceDisplay}${detail}\n${result.url}`.trim()
  await sendNotification({ title, message, priority: 5, tags: ['rotating_light'], click: result.url })
}
