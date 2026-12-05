import { describe, it, expect, beforeEach, afterEach } from 'vitest'
import { useStore } from '@/store/useStore'
import { shouldPlayAlertAudio } from '@/lib/alertFilter'
import { announceAlert } from '@/lib/alertAudio'
import type { Alert, AlertSubscription, Watchlist } from '@/types'

/**
 * Alert sounds follow the timeline: an alert makes a sound only when it lands
 * on the timeline, and only if a subscription that let it through has audio on.
 *
 * Before, every ingest path beeped right after addAlert whether or not the
 * store kept the alert (unsubscribed types, duplicates arriving over a second
 * feed, alerts older than a "Clear All"), and the per-subscription audio
 * switches were never read.
 */

const mk = (over: Partial<Alert> = {}): Alert => ({
  id: crypto.randomUUID(),
  symbol: 'AAPL',
  message: 'Apple beats on earnings',
  type: 'news',
  color: '#2563eb',
  timestamp: new Date(),
  read: false,
  ...over,
})

const wl = (id: string, symbols: string[]): Watchlist =>
  ({ id, name: id, symbols: symbols.map(symbol => ({ symbol })) } as unknown as Watchlist)

const sub = (watchlistId: string, alertType: AlertSubscription['alertType'], audioEnabled: boolean): AlertSubscription =>
  ({ id: `${watchlistId}-${alertType}`, watchlistId, alertType, audioEnabled })

// Count tones by standing in for the Web Audio API (Node has none).
let tones = 0
class FakeAudioContext {
  state = 'running'
  currentTime = 0
  destination = {}
  resume() {}
  createOscillator() {
    return { type: '', frequency: { value: 0 }, connect() {}, start() { tones++ }, stop() {} }
  }
  createGain() {
    return { gain: { setValueAtTime() {}, exponentialRampToValueAtTime() {} }, connect() {} }
  }
}

beforeEach(() => {
  tones = 0
  ;(globalThis as any).AudioContext = FakeAudioContext
  useStore.setState({
    alerts: [],
    hiddenAlertIds: new Set<string>(),
    removedAlertKeys: new Set<string>(),
    clearedSince: null,
    flaggedSymbols: new Set<string>(),
    watchlists: [wl('core', ['AAPL'])],
    alertSubscriptions: [sub('core', 'PRs', true)],
    config: {
      ...useStore.getState().config,
      excludePrPatterns: '',
      hideBlockedSymbols: false,
      audioEnabled: true,
      ttsEnabled: false,
      flaggedAlertSubscriptions: undefined,
    },
  })
})

afterEach(() => {
  delete (globalThis as any).AudioContext
})

// What every ingest path now does.
const ingest = (a: Alert) => { if (useStore.getState().addAlert(a)) announceAlert(a) }

describe('addAlert reports whether the alert was shown', () => {
  it('true for a new alert', () => {
    expect(useStore.getState().addAlert(mk())).toBe(true)
  })

  it('false for a duplicate', () => {
    useStore.getState().addAlert(mk({ dedupKey: 'pr:1' }))
    expect(useStore.getState().addAlert(mk({ dedupKey: 'pr:1' }))).toBe(false)
  })

  it('false when the subscription gate drops it', () => {
    expect(useStore.getState().addAlert(mk({ symbol: 'MSFT' }))).toBe(false)
  })

  it('false when it is older than a Clear All', () => {
    useStore.setState({ clearedSince: Date.now() })
    expect(useStore.getState().addAlert(mk({ timestamp: new Date(Date.now() - 60_000) }))).toBe(false)
  })
})

describe('sounds follow the timeline', () => {
  it('a shown alert sounds once', () => {
    ingest(mk())
    expect(tones).toBe(1)
  })

  it('the same PR arriving over a second feed sounds once, not twice', () => {
    ingest(mk({ dedupKey: 'pr:1' }))
    ingest(mk({ dedupKey: 'pr:1' }))
    expect(tones).toBe(1)
  })

  it('an alert for an unsubscribed symbol is silent', () => {
    ingest(mk({ symbol: 'MSFT' }))
    expect(tones).toBe(0)
  })

  it('the global audio switch still silences everything', () => {
    useStore.setState({ config: { ...useStore.getState().config, audioEnabled: false } })
    ingest(mk())
    expect(tones).toBe(0)
  })
})

describe('per-subscription audio switches are honoured', () => {
  it('a watchlist subscription with audio off shows the alert silently', () => {
    useStore.setState({ alertSubscriptions: [sub('core', 'PRs', false)] })
    ingest(mk())
    expect(useStore.getState().alerts).toHaveLength(1)
    expect(tones).toBe(0)
  })

  it('muting one watchlist does not silence a symbol another audible list carries', () => {
    useStore.setState({
      watchlists: [wl('core', ['AAPL']), wl('swing', ['AAPL'])],
      alertSubscriptions: [sub('core', 'PRs', false), sub('swing', 'PRs', true)],
    })
    ingest(mk())
    expect(tones).toBe(1)
  })

  it('unfiltered types (TradingView) always may sound', () => {
    useStore.setState({ alertSubscriptions: [] })
    ingest(mk({ symbol: 'MSFT', type: 'tradingview', message: 'TV cross' }))
    expect(tones).toBe(1)
  })
})

describe('shouldPlayAlertAudio — flagged symbols', () => {
  const flagged = new Set(['TSLA'])

  it('flagged with no setting yet: all-on default', () => {
    expect(shouldPlayAlertAudio(mk({ symbol: 'TSLA' }), flagged, [], [], undefined)).toBe(true)
  })

  it('flagged-list audio off for PRs: silent', () => {
    const cfg = { PRs: { enabled: true, audioEnabled: false } }
    expect(shouldPlayAlertAudio(mk({ symbol: 'TSLA' }), flagged, [], [], cfg)).toBe(false)
  })

  it('flagged-list audio off, but an audible watchlist carries it: sounds', () => {
    const cfg = { PRs: { enabled: true, audioEnabled: false } }
    expect(shouldPlayAlertAudio(mk({ symbol: 'TSLA' }), flagged, [wl('w', ['TSLA'])], [sub('w', 'PRs', true)], cfg)).toBe(true)
  })

  it('maps alert types onto subscription keys (filing → Filings)', () => {
    const cfg = { Filings: { enabled: true, audioEnabled: false }, PRs: { enabled: true, audioEnabled: true } }
    expect(shouldPlayAlertAudio(mk({ symbol: 'TSLA', type: 'filing' }), flagged, [], [], cfg)).toBe(false)
    expect(shouldPlayAlertAudio(mk({ symbol: 'TSLA', type: 'news' }), flagged, [], [], cfg)).toBe(true)
  })
})
