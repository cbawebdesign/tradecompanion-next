// Catalyst confirmation gate — ports the legacy CatalystScan logic.
//
// A catalyst headline alone is not an alert. We watch the symbol's 1-second
// bars for 20 min after the headline and only fire the alert once BOTH of
// these are true:
//   - cumulative dollar volume since the catalyst > DOLVOL_THRESHOLD
//   - bar high >= startPrice × the market-cap tier's multiplier
//
// Headlines that never move price/volume silently drop at the timeout.
// That's why the desktop app shows ~1 catalyst when the web client shows ~20.
//
// Market-cap tiers (agreed with Justin on the Dec 2 call, after Nvidia's
// Jensen news never alerted because 8% is a small-cap move):
//   - over $1B           → 3%
//   - $250M to $1B       → 5%
//   - smaller or unknown → 8% (the old single threshold)
// The cap comes from TC's StockData (MarketCap, in millions). Until it
// arrives the catalyst is held to the 8% default, which only errs strict.
//
// The 20-minute window is also from that call (was 45): a story that hasn't
// drawn money within 20 minutes isn't one to send.
//
// Design choices vs. legacy:
//   - Forward-only. If a polled catalyst's saveTime is several minutes old,
//     the confirmer only sees bars from now forward. Legacy backfills 1-min
//     bars from saveTime to now; we can add that later if needed.
//   - All pending state is module-level so it survives hook remounts.

import type { Alert } from '@/types'
import { alertTypeColorHex } from '@/lib/alertTypeColor'
import { parseEt } from '@/lib/etTime'

export interface PendingCatalyst {
  symbol: string
  saveTime: Date
  startPrice: number
  title: string
  resourceId?: string
  source: string       // 'polling' | 'signalr'
  expires: Date        // saveTime + TIMEOUT_MINUTES
  priceMult: number    // from the market-cap tier; DEFAULT_PRICE_MULT until the cap is known
  marketCapM?: number | null
}

interface ConfirmerCallbacks {
  onConfirmed: (cat: PendingCatalyst, bar: BarLike) => void
  subscribeSymbol: (symbol: string) => void
  /** Market cap in millions, or null if unknown. Optional: without it every catalyst uses the default. */
  lookupMarketCapM?: (symbol: string) => Promise<number | null>
}

interface BarLike {
  s: string              // symbol
  t?: string | Date      // bar timestamp
  o?: number             // open
  h?: number             // high
  l?: number             // low
  c?: number             // close
  v?: number             // volume
}

export const DEFAULT_PRICE_MULT = 1.08
/** Dollar volume needed inside the window. Placeholder until Justin gives the number. */
export const DOLVOL_THRESHOLD = 50_000
export const TIMEOUT_MINUTES = 20

/** The move a catalyst needs, by market cap in millions (null = not known to TC). */
export function priceMultForMarketCap(marketCapM: number | null | undefined): number {
  if (marketCapM == null || !(marketCapM > 0)) return DEFAULT_PRICE_MULT
  if (marketCapM > 1000) return 1.03
  if (marketCapM >= 250) return 1.05
  return DEFAULT_PRICE_MULT
}
const CLEANUP_INTERVAL_MS = 30_000

class CatalystConfirmer {
  private pending: PendingCatalyst[] = []
  private dolVolPerSymbol = new Map<string, number>()
  private subscribedSymbols = new Set<string>()
  private callbacks: ConfirmerCallbacks | null = null
  private cleanupTimer: ReturnType<typeof setInterval> | null = null

  setCallbacks(cb: ConfirmerCallbacks) {
    this.callbacks = cb
    if (!this.cleanupTimer) {
      this.cleanupTimer = setInterval(() => this.cleanupExpired(), CLEANUP_INTERVAL_MS)
    }
  }

  track(input: {
    symbol: string
    saveTime: Date
    startPrice: number
    title: string
    resourceId?: string
    source: string
  }): 'tracked' | 'expired' | 'duplicate' {
    const symbol = input.symbol.toUpperCase()
    const expires = new Date(input.saveTime.getTime() + TIMEOUT_MINUTES * 60_000)
    if (expires <= new Date()) return 'expired'

    const titleKey = (input.title || '').slice(0, 40)
    const dup = this.pending.find(p =>
      p.symbol === symbol &&
      p.saveTime.getTime() === input.saveTime.getTime() &&
      (p.title || '').slice(0, 40) === titleKey
    )
    if (dup) return 'duplicate'

    const cat: PendingCatalyst = {
      symbol,
      saveTime: input.saveTime,
      startPrice: input.startPrice,
      title: input.title,
      resourceId: input.resourceId,
      source: input.source,
      expires,
      priceMult: DEFAULT_PRICE_MULT,
    }
    this.pending.push(cat)
    this.lookupTier(cat)
    this.dolVolPerSymbol.set(symbol, 0)

    if (!this.subscribedSymbols.has(symbol)) {
      this.subscribedSymbols.add(symbol)
      this.callbacks?.subscribeSymbol(symbol)
    }
    return 'tracked'
  }

  onBar(bar: BarLike) {
    if (!bar?.s) return
    const symbol = bar.s.toUpperCase()
    const match = this.pending.find(p => p.symbol === symbol)
    if (!match) return

    const barTime = bar.t ? (typeof bar.t === 'string' ? parseEt(bar.t) : bar.t) : new Date()

    if (barTime >= match.expires) {
      this.drop(match)
      return
    }
    if (barTime < match.saveTime) return

    const avgPrice = ((bar.o ?? bar.c ?? 0) + (bar.c ?? 0)) / 2
    const volume = bar.v ?? 0
    const addedDolVol = avgPrice * volume
    const newDolVol = (this.dolVolPerSymbol.get(symbol) ?? 0) + addedDolVol
    this.dolVolPerSymbol.set(symbol, newDolVol)

    const priceThreshold = match.startPrice * match.priceMult
    const high = bar.h ?? bar.c ?? 0

    if (newDolVol > DOLVOL_THRESHOLD && high >= priceThreshold) {
      console.log(
        `[catalyst-confirm] ${symbol} fired — dolVol=$${newDolVol.toFixed(0)} ` +
        `high=${high} >= ${priceThreshold.toFixed(2)} (start=${match.startPrice}, ` +
        `+${Math.round((match.priceMult - 1) * 100)}% tier, cap=${match.marketCapM ?? '?'}M)`
      )
      this.callbacks?.onConfirmed(match, bar)
      this.drop(match)
    }
  }

  private cleanupExpired() {
    const now = new Date()
    const stillAlive: PendingCatalyst[] = []
    for (const p of this.pending) {
      if (now >= p.expires) {
        console.log(`[catalyst-confirm] ${p.symbol} timed out at ${TIMEOUT_MINUTES}min — dropped`)
      } else {
        stillAlive.push(p)
      }
    }
    this.pending = stillAlive
    for (const sym of Array.from(this.dolVolPerSymbol.keys())) {
      if (!this.pending.some(p => p.symbol === sym)) {
        this.dolVolPerSymbol.delete(sym)
      }
    }
  }

  /** Set the catalyst's move threshold from its market cap once the lookup answers. */
  private lookupTier(cat: PendingCatalyst) {
    const lookup = this.callbacks?.lookupMarketCapM
    if (!lookup) return
    lookup(cat.symbol)
      .then(capM => {
        cat.marketCapM = capM
        cat.priceMult = priceMultForMarketCap(capM)
      })
      .catch(() => { /* keep the default */ })
  }

  private drop(p: PendingCatalyst) {
    this.pending = this.pending.filter(x => x !== p)
    if (!this.pending.some(x => x.symbol === p.symbol)) {
      this.dolVolPerSymbol.delete(p.symbol)
    }
  }

  stats() {
    return {
      pending: this.pending.length,
      subscribed: this.subscribedSymbols.size,
    }
  }
}

export const catalystConfirmer = new CatalystConfirmer()

export function buildConfirmedAlert(cat: PendingCatalyst, bar: BarLike): Alert {
  const priceSuffix = cat.startPrice ? ` ($${cat.startPrice.toFixed(2)})` : ''
  return {
    id: crypto.randomUUID(),
    // Keyed on the story id, not saveTime: the login backfill reads these same
    // catalysts back out of Airtable, which stores the id but not saveTime. Same
    // key on both paths is what stops a mid-session refresh showing each one
    // twice. saveTime stays as the fallback for a catalyst with no resourceId.
    dedupKey: cat.resourceId
      ? `cat:rid:${cat.resourceId}`
      : `cat:${cat.symbol}-${cat.saveTime.toISOString()}`,
    source: `catalystConfirmer:${cat.source}`,
    symbol: cat.symbol,
    message: `${cat.title}${priceSuffix}`,
    type: 'catalyst',
    color: alertTypeColorHex('catalyst'),
    timestamp: bar.t ? (typeof bar.t === 'string' ? parseEt(bar.t) : bar.t) : new Date(),
    read: false,
    url: cat.resourceId ? `/api/pr?id=${cat.resourceId}` : undefined,
  }
}
