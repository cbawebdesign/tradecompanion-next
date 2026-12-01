import { describe, it, expect } from 'vitest'
import { deletionKeys, isDeletedAlert, priceAlertKeys, mergeSnapshot, applyRemoteClear, addRemovedKeys } from '@/lib/timelineSync'
import { parseEt } from '@/lib/etTime'
import type { Alert } from '@/types'

const alert = (over: Partial<Alert>): Alert => ({
  id: Math.random().toString(36).slice(2), symbol: 'ARAI', message: 'x', type: 'news',
  color: '#fff', timestamp: new Date(), read: false, ...over,
})

describe('price alerts delete across copies (11/30)', () => {
  // The desktop and the laptop each fire their own copy off their own quote.
  const desktop = alert({ type: 'price', message: 'Price hit lower alert $2.25 (now $2.24)', dedupKey: 'lower-ARAI-2.25-1796090000000', timestamp: new Date('2026-11-30T15:00:59Z') })
  const laptop = alert({ type: 'price', message: 'Price hit lower alert $2.25 (now $2.23)', dedupKey: 'lower-ARAI-2.25-1796090000900', timestamp: new Date('2026-11-30T15:01:01Z') })

  it('an X on one copy removes the other copy\'s alert', () => {
    const removed = addRemovedKeys(new Set(), deletionKeys(desktop))
    expect(isDeletedAlert(laptop, removed)).toBe(true)
  })
  it('the same level hit again later is a new alert', () => {
    const removed = addRemovedKeys(new Set(), deletionKeys(desktop))
    const later = { ...laptop, timestamp: new Date('2026-11-30T15:20:00Z') }
    expect(isDeletedAlert(later, removed)).toBe(false)
  })
  it('a different level or side is not swallowed', () => {
    const removed = addRemovedKeys(new Set(), deletionKeys(desktop))
    expect(isDeletedAlert({ ...laptop, message: 'Price hit lower alert $2.10 (now $2.09)' }, removed)).toBe(false)
    expect(isDeletedAlert({ ...laptop, message: 'Price hit upper alert $2.25 (now $2.26)' }, removed)).toBe(false)
  })
  it('only price alerts get these keys', () => {
    expect(priceAlertKeys(alert({ message: 'Price hit lower alert $2.25 (now $2.24)' }))).toEqual([])
  })
})

describe('copies in different zones agree on when an alert happened', () => {
  // AlertsBySymbol / saveTime_et / alertTimeEt send Eastern wall clock with no
  // zone. Read through parseEt, the instant is the same on every computer.
  const raw = '2026-11-30T17:40:45.943'
  it('a zone-less server time is one instant everywhere', () => {
    expect(parseEt(raw).toISOString()).toBe('2026-11-30T22:40:45.943Z')
  })
  it('Clear All on one copy clears that alert on the other', () => {
    const onLaptop = alert({ timestamp: parseEt(raw) })
    const clearedAt = Date.parse('2026-11-30T23:00:00Z') // 18:00 ET, after the alert
    const next = applyRemoteClear({ alerts: [onLaptop], hiddenAlertIds: new Set(), removedAlertKeys: new Set(), clearedSince: null }, clearedAt)
    expect(next.alerts).toHaveLength(0)
  })
  it('a snapshot\'s clear line drops it on refresh too', () => {
    const onLaptop = alert({ timestamp: parseEt(raw) })
    const next = mergeSnapshot(
      { alerts: [onLaptop], hiddenAlertIds: new Set(), removedAlertKeys: new Set(), clearedSince: null },
      { alerts: [], removedKeys: [], clearedSince: Date.parse('2026-11-30T23:00:00Z') },
    )
    expect(next.alerts).toHaveLength(0)
  })
})
