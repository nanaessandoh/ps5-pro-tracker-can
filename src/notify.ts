import axios from 'axios'
import type { StockResult } from './types.ts'

export async function sendAlert(result: StockResult, title = '🚨 PS5 Pro IN STOCK'): Promise<void> {
  if (!process.env.NTFY_TOPIC) {
    throw new Error('NTFY_TOPIC env var not set')
  }

  const body = `${result.retailer} — $${result.price}\n${result.url}`

  await axios.post(
    `https://ntfy.sh/${process.env.NTFY_TOPIC}`,
    body,
    {
      headers: {
        Title: title,
        Priority: 'max',
        Tags: 'rotating_light',
        Click: result.url,
      },
    }
  )
}
