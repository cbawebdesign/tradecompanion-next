import { describe, it, expect, beforeEach } from 'vitest'
import {
  catalystConfirmer,
  priceMultForMarketCap,
  DEFAULT_PRICE_MULT,
  DOLVOL_THRESHOLD,
  TIMEOUT_MINUTES,
} from '@/lib/catalystConfirmer'

/**
 * Catalyst PRs need a bigger move from a small company than from a large one
 * (Dec 2 call: Nvidia's Jensen news never alerted because 8% is a small-cap
 * move). Tiers: over $1B → 3%, $250M–$1B → 5%, smaller or unknown → 8%.
 */

describe('priceMultForMarketCap', () => {
  it('over $1B → 3%', () => {
    expect(priceMultForMarketCap(3_025_273)).toBe(1.03) // NVDA, in millions
    expect(priceMultForMarketCap(1000.01)).toBe(1.03)
  })
  it('$250M to $1B → 5%', () => {
    expect(priceMultForMarketCap(1000)).toBe(1.05)
    expect(priceMultForMarketCap(250)).toBe(1.05)
  })
  it('under $250M, or no figure → the 8% default', () => {
    expect(priceMultForMarketCap(249.9)).toBe(DEFAULT_PRICE_MULT)
    expect(priceMultForMarketCap(null)).toBe(DEFAULT_PRICE_MULT)
    expect(priceMultForMarketCap(undefined)).toBe(DEFAULT_PRICE_MULT)
    expect(priceMultForMarketCap(0)).toBe(DEFAULT_PRICE_MULT)
  })
  it('the window is 20 minutes', () => {
    expect(TIMEOUT_MINUTES).toBe(20)
  })
})

describe('confirmation uses the tier', () => {
  let fired: string[]
  let caps: Record<string, number | null>
  let seq = 0

  beforeEach(() => {
    fired = []
    caps = {}
    catalystConfirmer.setCallbacks({
      subscribeSymbol: () => {},
      onConfirmed: (cat) => { fired.push(cat.symbol) },
      lookupMarketCapM: async (s) => caps[s] ?? null,
    })
  })

  // A fresh symbol per test: the confirmer is a module-level singleton.
  const track = (cap: number | null) => {
    const symbol = `T${++seq}`
    caps[symbol] = cap
    catalystConfirmer.track({
      symbol,
      saveTime: new Date(Date.now() - 60_000),
      startPrice: 10,
      title: 'Company announces something',
      source: 'test',
    })
    return symbol
  }
  // Enough dollar volume to clear the bar on its own, at the given high.
  const bar = (s: string, high: number) =>
    catalystConfirmer.onBar({ s, t: new Date(), o: high, h: high, c: high, v: Math.ceil((DOLVOL_THRESHOLD * 2) / high) })
  const settle = () => new Promise(r => setTimeout(r, 0))

  it('a large cap fires on a 3% move', async () => {
    const s = track(5000)
    await settle()
    bar(s, 10.31)
    expect(fired).toEqual([s])
  })

  it('a mid cap does not fire on 3%, does on 5%', async () => {
    const s = track(500)
    await settle()
    bar(s, 10.31)
    expect(fired).toEqual([])
    bar(s, 10.5)
    expect(fired).toEqual([s])
  })

  it('a symbol TC has no market cap for needs the 8% default', async () => {
    const s = track(null)
    await settle()
    bar(s, 10.5)
    expect(fired).toEqual([])
    bar(s, 10.8)
    expect(fired).toEqual([s])
  })

  it('the price move alone is not enough without the dollar volume', async () => {
    const s = track(5000)
    await settle()
    catalystConfirmer.onBar({ s, t: new Date(), o: 11, h: 11, c: 11, v: 100 })
    expect(fired).toEqual([])
  })

  it('a catalyst older than the window is not tracked', () => {
    expect(catalystConfirmer.track({
      symbol: 'OLD',
      saveTime: new Date(Date.now() - (TIMEOUT_MINUTES + 1) * 60_000),
      startPrice: 10,
      title: 'x',
      source: 'test',
    })).toBe('expired')
  })
})
