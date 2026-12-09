import { describe, it, expect, beforeEach } from 'vitest'
import { useStore } from '@/store/useStore'
import { planAlertAudio, announceAlert, _resetAudioQueue, _queueLength, MAX_QUEUE } from '@/lib/alertAudio'
import { DEFAULT_RULE_SET } from '@/lib/audioRules'
import type { Alert } from '@/types'

/**
 * The player's gate: whether an alert that hit the timeline makes its sound
 * NOW. The rules (which sound) are tested in audioRules.test.ts.
 */

const mk = (over: Partial<Alert> = {}): Alert => ({
  id: crypto.randomUUID(),
  symbol: 'ABCD',
  message: '▲ 40% intraday',
  type: 'scanner',
  color: '#2563eb',
  timestamp: new Date(),
  read: false,
  ...over,
})

beforeEach(() => {
  _resetAudioQueue()
  useStore.setState({
    alerts: [],
    hiddenAlertIds: new Set<string>(),
    removedAlertKeys: new Set<string>(),
    clearedSince: null,
    flaggedSymbols: new Set(['ABCD']),
    watchlists: [],
    alertSubscriptions: [],
    audioRules: DEFAULT_RULE_SET,
    config: {
      ...useStore.getState().config,
      excludePrPatterns: '',
      hideBlockedSymbols: false,
      audioEnabled: true,
      audioCategories: {},
      audioPausedUntil: null,
    },
  })
})

const setConfig = (patch: Partial<ReturnType<typeof useStore.getState>['config']>) =>
  useStore.setState({ config: { ...useStore.getState().config, ...patch } })

describe('addAlert reports whether the alert was shown', () => {
  it('true for a new alert, false for a duplicate', () => {
    expect(useStore.getState().addAlert(mk({ dedupKey: 'k1' }))).toBe(true)
    expect(useStore.getState().addAlert(mk({ dedupKey: 'k1' }))).toBe(false)
  })
  it('false when the subscription gate drops it', () => {
    expect(useStore.getState().addAlert(mk({ type: 'news', symbol: 'MSFT', message: 'offering' }))).toBe(false)
  })
  it('false when it is older than a Clear All', () => {
    useStore.setState({ clearedSince: Date.now() })
    expect(useStore.getState().addAlert(mk({ timestamp: new Date(Date.now() - 60_000) }))).toBe(false)
  })
})

describe('gate', () => {
  it('plays a scanner alert with the default rules', () => {
    expect(planAlertAudio(mk())).toEqual({ steps: [{ kind: 'clip', url: 'builtin:scanner' }], category: 'scanner' })
  })
  it('global switch off → silent', () => {
    setConfig({ audioEnabled: false })
    expect(planAlertAudio(mk())).toEqual({ silent: 'audio-off' })
  })
  it('category switched off → silent; others still play', () => {
    setConfig({ audioCategories: { scanner: false } })
    expect(planAlertAudio(mk())).toEqual({ silent: 'category-off' })
    expect('steps' in planAlertAudio(mk({ type: 'news', message: 'Prices public offering' }))).toBe(true)
  })
  it('paused → silent until the pause runs out', () => {
    const now = Date.now()
    setConfig({ audioPausedUntil: now + 60_000 })
    expect(planAlertAudio(mk(), {}, now)).toEqual({ silent: 'paused' })
    expect('steps' in planAlertAudio(mk({ timestamp: new Date(now + 61_000) }), {}, now + 61_000)).toBe(true)
  })
  it('an alert older than 5 minutes (replay, late backfill) → silent', () => {
    expect(planAlertAudio(mk({ timestamp: new Date(Date.now() - 6 * 60_000) }))).toEqual({ silent: 'stale' })
  })
  it('no rule for the alert → silent', () => {
    expect(planAlertAudio(mk({ type: 'news', message: 'Reports earnings' }))).toEqual({ silent: 'no-rule' })
  })
  it('price alerts play their own sound (no speech in phase 1)', () => {
    expect(planAlertAudio(mk({ type: 'price', message: 'Price hit upper alert' }), { price: 4.25 })).toEqual({
      steps: [{ kind: 'clip', url: 'builtin:price' }],
      category: 'priceAlerts',
    })
  })
})

describe('bursts (the 7:00–9:00 PR dumps)', () => {
  it('queues at most a few sounds and drops the rest', () => {
    for (let i = 0; i < 20; i++) announceAlert(mk({ symbol: `SYM${i}` }))
    // One is playing (taken off the queue), MAX_QUEUE wait, the rest dropped.
    expect(_queueLength()).toBe(MAX_QUEUE)
  })
})
