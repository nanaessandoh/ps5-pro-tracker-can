import { BUY_MODES, type BuyMode } from './config.ts'

export const TEST_BUY_USAGE =
  `Usage: npm run amazon:test-buy -- --asin <ASIN> --mode <${BUY_MODES.join('|')}> --max-price <N> [--live]`

export interface TestArgs {
  asin: string
  mode: BuyMode
  maxPrice: number
  live: boolean
}

const VALUE_FLAGS = ['--asin', '--mode', '--max-price'] as const

/** Arguments of scripts/amazon-test-buy.ts. Throws an Error starting with the usage line. */
export function parseTestArgs(argv: string[]): TestArgs {
  const fail = (why: string): never => {
    throw new Error(`${TEST_BUY_USAGE}\n${why}`)
  }
  const values = new Map<string, string>()
  let live = false
  for (let i = 0; i < argv.length; i++) {
    const flag = argv[i]
    if (flag === '--live') {
      live = true
    } else if ((VALUE_FLAGS as readonly string[]).includes(flag)) {
      if (values.has(flag)) fail(`${flag} given twice`)
      if (i + 1 >= argv.length) fail(`${flag} needs a value`)
      values.set(flag, argv[++i])
    } else {
      fail(`unknown argument ${flag}`)
    }
  }

  const asin = values.get('--asin') ?? fail('--asin is required')
  if (!/^[A-Z0-9]{10}$/.test(asin)) fail(`--asin must be 10 capital letters or digits, got "${asin}"`)
  const mode = values.get('--mode') ?? fail('--mode is required')
  if (!(BUY_MODES as readonly string[]).includes(mode)) fail(`--mode must be one of ${BUY_MODES.join(', ')}, got "${mode}"`)
  const rawPrice = values.get('--max-price') ?? fail('--max-price is required')
  const maxPrice = /^\d+(\.\d+)?$/.test(rawPrice) ? Number(rawPrice) : NaN
  if (!(maxPrice > 0)) fail(`--max-price must be a positive number, got "${rawPrice}"`)

  return { asin, mode: mode as BuyMode, maxPrice, live }
}
