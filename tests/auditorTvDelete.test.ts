import { describe, it, expect, beforeEach } from 'vitest'
import { useStore } from '@/store/useStore'
import { buildAuditDedupKey } from '@/hooks/useAlertAuditor'
import { buildSnapshot, mergeSnapshot } from '@/lib/timelineSync'
import type { Alert } from '@/types'

/**
 * Justin, 12/10: "Halt alerts are working great but there's some sort of bug
 * where they reappear later in the day ... after already deleting them."
 *
 * Halt alerts arrive as TradingView alerts keyed tv:<server id>, and a deleted
 * TradingView alert is remembered by that key alone (the same setup can fire
 * again, so the message is never used). The alert auditor rebuilt the same
 * alert under an audit:<symbol>-<type>-<message> key, which no deletion ever
 * matched, so its copy — on this device or merged in from another open copy —
 * came back.
 */

const SERVER_ID = '639010000000000000-halt'
const TEXT = 'BRKHW -- News Pending -- Est. Resumption 8:10 AM'

const live = (): Alert => ({
  id: crypto.randomUUID(),
  dedupKey: `tv:${SERVER_ID}`,
  symbol: 'BRKHW',
  message: TEXT,
  type: 'tradingview',
  color: '#000',
  timestamp: new Date('2026-12-10T12:54:38Z'),
  read: false,
})

const audited = (dedupKey: string): Alert => ({ ...live(), id: crypto.randomUUID(), dedupKey, source: 'useAlertAuditor' })

const visible = () => {
  const s = useStore.getState()
  return s.alerts.filter(a => !s.hiddenAlertIds.has(a.id))
}

beforeEach(() => {
  useStore.setState({
    alerts: [],
    hiddenAlertIds: new Set<string>(),
    removedAlertKeys: new Set<string>(),
    clearedSince: null,
    flaggedSymbols: new Set(['BRKHW']),
    watchlists: [],
    alertSubscriptions: [],
  })
})

describe('auditor key for TradingView rows', () => {
  it('is tv:<id> when the row carries the server id', () => {
    expect(buildAuditDedupKey({ id: SERVER_ID, text: '{}' }, 'BRKHW', 'tradingview', TEXT)).toBe(`tv:${SERVER_ID}`)
  })

  it('falls back to the old key when an older server sends no id', () => {
    expect(buildAuditDedupKey({ text: '{}' }, 'BRKHW', 'tradingview', TEXT)).toMatch(/^audit:/)
  })

  it('leaves other types alone (trade exchange id is not a tv id)', () => {
    expect(buildAuditDedupKey({ id: '42' }, 'BRKHW', 'trade_exchange', 'x')).toBe('tx:42')
  })
})

describe('a deleted halt stays deleted', () => {
  it("the auditor's copy is hidden once it uses the server id", () => {
    const a = live()
    useStore.getState().addAlert(a)
    useStore.getState().removeAlert(a.id)
    // Later the deleted alert has dropped out of the store (500 cap / reload)
    // and the auditor finds it again.
    useStore.setState({ alerts: [], hiddenAlertIds: new Set() })
    const key = buildAuditDedupKey({ id: SERVER_ID }, 'BRKHW', 'tradingview', TEXT)
    useStore.getState().addAlerts([audited(key)])
    expect(visible()).toHaveLength(0)
  })

  it('the old audit: key is what brought it back', () => {
    const a = live()
    useStore.getState().addAlert(a)
    useStore.getState().removeAlert(a.id)
    useStore.setState({ alerts: [], hiddenAlertIds: new Set() })
    const key = buildAuditDedupKey({}, 'BRKHW', 'tradingview', TEXT)
    useStore.getState().addAlerts([audited(key)])
    expect(visible()).toHaveLength(1)
  })

  it("another open copy's auditor-built halt merges in hidden", () => {
    const a = live()
    useStore.getState().addAlert(a)
    useStore.getState().removeAlert(a.id)
    const other = audited(buildAuditDedupKey({ id: SERVER_ID }, 'BRKHW', 'tradingview', TEXT))
    const s = useStore.getState()
    const merged = mergeSnapshot(
      { alerts: s.alerts, hiddenAlertIds: s.hiddenAlertIds, removedAlertKeys: s.removedAlertKeys, clearedSince: s.clearedSince },
      // The other copy never saw the delete: its own snapshot of its timeline.
      buildSnapshot({ alerts: [other], hiddenAlertIds: new Set(), removedAlertKeys: new Set(), clearedSince: null }, 'b', 'a') as never,
    )
    const shown = merged.alerts.filter(x => !merged.hiddenAlertIds.has(x.id))
    expect(shown).toHaveLength(0)
  })
})
