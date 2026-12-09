// Mute one stock's halt alerts for the rest of the trading day (Justin, Dec 7:
// "Some of these stocks will halt 5-10-20 times a day and once the user has
// made the decision to not trade that stock, it would be great to be able to
// disable halt notifications on that stock for the rest of the day." WFF
// halted 38 times on Dec 7.)
//
// A muted stock's halts are kept off the timeline and make no sound. The list
// is tied to the Eastern date it was made on, so it clears itself the next
// day with nothing to reset. It rides the settings blob, so muting on one
// computer mutes on the others.

import { isHaltMessage } from '@/lib/audioRules'
import { etDateString } from '@/lib/etTime'

export interface HaltMutes {
  /** etDateString() of the day the list applies to. */
  date: string
  symbols: string[]
}

/** The symbols muted today (empty if the list is from an earlier day). */
export function mutedHaltSymbols(mutes: HaltMutes | null | undefined, now: number = Date.now()): string[] {
  if (!mutes || mutes.date !== etDateString(now) || !Array.isArray(mutes.symbols)) return []
  return mutes.symbols
}

export function isHaltMuted(
  alert: { symbol?: string; message?: string },
  mutes: HaltMutes | null | undefined,
  now: number = Date.now(),
): boolean {
  if (!isHaltMessage(alert.message)) return false
  const muted = mutedHaltSymbols(mutes, now)
  if (muted.length === 0) return false
  const sym = (alert.symbol || alert.message?.trim().split(/\s+/)[0] || '').toUpperCase()
  return muted.includes(sym)
}

export function withHaltMuted(mutes: HaltMutes | null | undefined, symbol: string, now: number = Date.now()): HaltMutes {
  const sym = symbol.trim().toUpperCase()
  const today = mutedHaltSymbols(mutes, now)
  return { date: etDateString(now), symbols: today.includes(sym) ? today : [...today, sym] }
}

export function withHaltUnmuted(mutes: HaltMutes | null | undefined, symbol: string, now: number = Date.now()): HaltMutes {
  const sym = symbol.trim().toUpperCase()
  return { date: etDateString(now), symbols: mutedHaltSymbols(mutes, now).filter(s => s !== sym) }
}
