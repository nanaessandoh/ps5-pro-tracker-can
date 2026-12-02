// Playwright error messages append a "Call log:" with full request headers, including
// the Amazon session cookies. Anything that leaves the process (ntfy, logs) must use
// only the first line.
const ANSI = /\u001b\[[0-9;]*m/g

export function errorSummary(e: unknown): string {
  const raw = e instanceof Error ? e.message : String(e)
  const first = raw.replace(ANSI, '').split('\n')[0].trim()
  return first || 'unknown error'
}
