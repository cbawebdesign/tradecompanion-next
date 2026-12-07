import { describe, it, expect, beforeEach } from 'vitest'
import { isHaltMuted, mutedHaltSymbols, withHaltMuted, withHaltUnmuted } from '@/lib/haltMute'
import { useStore } from '@/store/useStore'
import { buildSyncPayload } from '@/lib/syncPayload'
import type { Alert } from '@/types'

/** Justin, Dec 7: mute WFF's halts for the rest of the day (it halted 38 times). */

const MON = new Date('2026-12-07T18:00:00Z').getTime()   // 1pm ET Monday
const TUE = new Date('2026-12-08T14:00:00Z').getTime()   // 9am ET Tuesday
const halt = (sym: string, n = 30) => ({ symbol: sym, message: `${sym} -- Halted Down -- ${n}th Halt -- $2,691,629 in volume` })

describe('halt mutes', () => {
  it("mutes that stock's halts today, not other stocks and not its other alerts", () => {
    const m = withHaltMuted(null, 'wff', MON)
    expect(isHaltMuted(halt('WFF'), m, MON)).toBe(true)
    expect(isHaltMuted({ symbol: 'WFF', message: 'WFF -- News Pending -- Resumption TBD' }, m, MON)).toBe(true)
    expect(isHaltMuted(halt('AGXI'), m, MON)).toBe(false)
    expect(isHaltMuted({ symbol: 'WFF', message: 'WFF Announces Offering' }, m, MON)).toBe(false)
  })

  it('clears itself the next day', () => {
    const m = withHaltMuted(null, 'WFF', MON)
    expect(isHaltMuted(halt('WFF'), m, TUE)).toBe(false)
    expect(mutedHaltSymbols(m, TUE)).toEqual([])
    // Muting something on Tuesday starts a fresh list.
    expect(withHaltMuted(m, 'AGXI', TUE).symbols).toEqual(['AGXI'])
  })

  it('unmute, and muting twice does not duplicate', () => {
    let m = withHaltMuted(null, 'WFF', MON)
    m = withHaltMuted(m, 'WFF', MON)
    m = withHaltMuted(m, 'AGXI', MON)
    expect(m.symbols).toEqual(['WFF', 'AGXI'])
    m = withHaltUnmuted(m, 'wff', MON)
    expect(m.symbols).toEqual(['AGXI'])
  })
})

describe('on the timeline', () => {
  const mk = (over: Partial<Alert>): Alert => ({
    id: crypto.randomUUID(), symbol: 'WFF', message: halt('WFF').message, type: 'tradingview',
    color: '#34d399', timestamp: new Date(), read: false, ...over,
  })

  beforeEach(() => {
    useStore.setState({
      alerts: [], hiddenAlertIds: new Set(), removedAlertKeys: new Set(), clearedSince: null,
      config: { ...useStore.getState().config, mutedHalts: withHaltMuted(null, 'WFF') },
    } as any)
  })

  it('a muted halt never lands (so it makes no sound)', () => {
    expect(useStore.getState().addAlert(mk({}))).toBe(false)
    expect(useStore.getState().alerts).toHaveLength(0)
  })

  it("another stock's halt still lands", () => {
    expect(useStore.getState().addAlert(mk({ symbol: 'AGXI', message: halt('AGXI').message }))).toBe(true)
  })

  it('the mute follows the login to the other copies', () => {
    useStore.setState({ watchlists: [{ id: 'w', name: 'Main', symbols: [{ symbol: 'X' }] }] } as any)
    const blob = JSON.parse(buildSyncPayload(useStore.getState())!.configs.webConfig)
    expect(blob.mutedHalts.symbols).toEqual(['WFF'])
  })
})
