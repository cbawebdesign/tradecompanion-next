import { create } from 'zustand'
import { persist, createJSONStorage } from 'zustand/middleware'
import type { Alert, Quote, Watchlist, WatchlistSymbol, AppConfig, ConnectionState, ScannerAlert, AlertSubscription, AlertType } from '@/types'
import { logAlert } from '@/lib/alertLogger'
import { shouldShowAlert, GATED_SUBSCRIPTION_KEYS } from '@/lib/alertFilter'
import { shouldBlacklistAlert } from '@/lib/excludePrPatterns'
import { isSymbolBlocked } from '@/lib/symbolBlocklist'
import { foldStandaloneIntoWatchlists, staleTriggeredKeys } from '@/lib/priceAlertHome'
import { normalizeAlertMessage } from '@/lib/alertDedup'
import { createDedupedStorage } from '@/lib/dedupedStorage'
import {
  sortAlertsByTimestampDesc, deletionKeys, isDeletedAlert, addRemovedKeys, emitTimelineAction,
  applyRemoteMessage, type TimelineMessage,
} from '@/lib/timelineSync'
import { parseEt } from '@/lib/etTime'

// Pane identifiers for focus management
export type PaneId = 'watchlist' | 'alertbar' | 'alerts' | 'scanner' | null

interface AppState {
  // Connection state
  connectionState: ConnectionState
  setConnectionState: (state: ConnectionState) => void

  // Initial startup window. True for ~8 seconds after app mount so the
  // various initial fetches (SignalR backfill, Airtable poll, TX poll,
  // catalyst poll, etc.) have a chance to land before we render. Used to
  // show a "Loading alerts…" placeholder instead of the million-row scroll
  // Justin's been seeing on app start.
  isBootstrapping: boolean
  setBootstrapping: (value: boolean) => void

  // Focus/Active pane management
  activePane: PaneId
  setActivePane: (pane: PaneId) => void

  // Selected items
  selectedSymbol: string | null
  setSelectedSymbol: (symbol: string | null) => void
  selectedWatchlistId: string | null
  setSelectedWatchlistId: (id: string | null) => void
  activeTab: number
  setActiveTab: (tab: number) => void

  // Chart mode
  chartMode: boolean
  setChartMode: (enabled: boolean) => void
  toggleChartMode: () => void

  // Alerts
  alerts: Alert[]
  // True when the alert landed visibly on the timeline. False when it was
  // dropped (subscription gate, blacklist, blocklist, cleared floor, duplicate)
  // or added hidden because it was deleted earlier. Only a true should make a
  // sound — see announceAlert in lib/alertAudio.
  addAlert: (alert: Alert) => boolean
  addAlerts: (alerts: Alert[]) => void
  markAlertRead: (id: string) => void
  clearAlerts: () => void
  // Set when the user explicitly clears the timeline. The alert auditor uses
  // this as a floor for its "since" cutoff so cleared alerts don't get pulled
  // back in by the next backfill. Persisted across reloads — once cleared,
  // gone for the rest of the day.
  clearedSince: number | null
  hiddenAlertIds: Set<string>
  // Keys of alerts the user DELETED (see deletionKeys in lib/timelineSync), so
  // nothing — auditor, backfill, poll, another open copy — re-adds them.
  // Persisted, and capped at the newest 2000.
  removedAlertKeys: Set<string>
  hideAlert: (id: string) => void
  removeAlert: (id: string) => void
  // Another open copy of this login: its timeline on boot, or a delete / hide /
  // clear made there. Never re-announced (lib/timelineSyncClient).
  applyRemoteTimeline: (msg: TimelineMessage) => void

  // Quotes (real-time)
  quotes: Record<string, Quote>
  updateQuote: (quote: Quote) => void
  updateQuotes: (quotes: Quote[]) => void

  // Previous closes for % change calculation
  prevCloses: Record<string, number>
  setPrevCloses: (prevCloses: Record<string, number>) => void

  // Price alert tracking (to avoid duplicate alerts)
  triggeredPriceAlerts: Set<string>
  addTriggeredPriceAlert: (key: string) => void
  removeTriggeredPriceAlert: (key: string) => void
  clearTriggeredPriceAlerts: () => void

  // Watchlists
  watchlists: Watchlist[]
  setWatchlists: (watchlists: Watchlist[]) => void
  addWatchlist: (name: string) => void
  removeWatchlist: (id: string) => void
  addSymbolToWatchlist: (watchlistId: string, symbol: WatchlistSymbol) => void
  removeSymbolFromWatchlist: (watchlistId: string, symbol: string) => void
  updateSymbolInWatchlist: (watchlistId: string, symbol: WatchlistSymbol) => void
  setPriceAlertEverywhere: (symbol: string, field: 'upperAlert' | 'lowerAlert', value: number | null) => void
  // Set a price alert from the timeline, where the symbol may not be tracked yet.
  // Returns the watchlist name it had to add the symbol to, or null if it was
  // already tracked — the caller surfaces that so the write is never silent.
  setPriceAlertFromTimeline: (symbol: string, field: 'upperAlert' | 'lowerAlert', value: number | null) => string | null
  /**
   * Price alerts for symbols that are NOT on any watchlist — typically ones
   * that are only flagged.
   *
   * Justin: "When I add a price alert from the timeline and the stock is on a
   * flagged list but not a watch list, TC will automatically put the stock on
   * a random watch list. Please fix."
   *
   * The add existed because usePriceAlerts only ever walked watchlists, so an
   * alert on an untracked symbol could never fire. Giving those alerts their
   * own home fixes the real problem instead of quietly reorganising his lists.
   */
  standaloneAlerts: Record<string, { upperAlert: number | null; lowerAlert: number | null }>
  /**
   * When watchlists or standaloneAlerts last changed IN ANY WINDOW (ms). Every
   * window persists its whole state, so without this an older copy from a
   * pop-out could overwrite a newer edit — see useCrossWindowSync.
   */
  watchlistsUpdatedAt: number
  reorderWatchlists: (orderedIds: string[]) => void

  // Flagged symbols
  flaggedSymbols: Set<string>
  toggleFlag: (symbol: string) => void
  isFlagged: (symbol: string) => boolean

  // Favorited sectors/themes (keyed "kind:value", e.g. "theme:Space"). Capped
  // at 10 — they surface as tiles on the Alerts page.
  favoriteThemes: string[]
  toggleFavoriteTheme: (key: string) => void

  // Config
  config: AppConfig
  updateConfig: (updates: Partial<AppConfig>) => void

  // Scanner alerts
  scannerAlerts: ScannerAlert[]
  addScannerAlert: (alert: ScannerAlert) => void
  clearScannerAlerts: () => void

  // Alert subscriptions (what alerts to receive)
  alertSubscriptions: AlertSubscription[]
  addAlertSubscription: (alertType: AlertType, watchlistId: string) => void
  removeAlertSubscription: (id: string) => void
  toggleAlertSubscriptionAudio: (id: string) => void
  // One-time "pre-Phase-1 all-on seed" guard. Once the user has gone through
  // migration (even if they immediately turned everything off), the seed
  // must never re-run — empty alertSubscriptions is a valid user choice.
  hasMigratedSubs: boolean

}

const defaultAlertSounds: Record<string, { enabled: boolean; frequency: number; duration: number }> = {
  news: { enabled: true, frequency: 800, duration: 150 },
  filing: { enabled: true, frequency: 600, duration: 200 },
  tweet: { enabled: true, frequency: 900, duration: 120 },
  catalyst: { enabled: true, frequency: 700, duration: 180 },
  trade_exchange: { enabled: true, frequency: 750, duration: 150 },
  tradingview: { enabled: true, frequency: 1000, duration: 200 },
  price: { enabled: true, frequency: 1200, duration: 150 },
  rss: { enabled: true, frequency: 500, duration: 250 },
  mail: { enabled: true, frequency: 550, duration: 200 },
  scanner: { enabled: true, frequency: 850, duration: 150 },
}

export const defaultConfig: AppConfig = {
  tradingViewId: '',
  apiKey: '',
  hubUrl: 'https://tradecompanion3.azurewebsites.net/api',
  audioEnabled: true,
  ttsEnabled: false,
  alertBarHeight: 200,
  alertBarHeightPercent: 25,
  watchlistSplitPercent: 50,
  flaggedListSplitPercent: 50,
  marketCapMin: 0,
  marketCapMax: 999999999999,
  theme: 'blue',
  grokApiKey: '',
  userKey: '',
  newsApiKey: '',
  excludeFilings: '',
  excludePrPatterns: '',
  filteredPrPositive: '',
  filteredPrNegative: '',
  showAllTradeExchange: false,
  xShowAllTweets: '',
  bannedScannerSymbols: '',
  ahkEnabled: false,
  ahkUrl: 'http://localhost:9876',
  alertSounds: defaultAlertSounds,
}

const dedupedLocalStorage = createDedupedStorage(() => localStorage)

// How long a websocket print outranks a REST snapshot price. A thin name that
// has not printed for longer than this still gets the snapshot's newer price.
export const LIVE_QUOTE_WINS_MS = 2 * 60 * 1000

export const useStore = create<AppState>()(
  persist(
    (set, get) => ({
      // Connection state
      connectionState: 'disconnected',
      setConnectionState: (connectionState) => set({ connectionState }),

      isBootstrapping: true,
      setBootstrapping: (isBootstrapping) => set({ isBootstrapping }),

      // Focus/Active pane management
      activePane: null,
      setActivePane: (activePane) => set({ activePane }),

      // Selected items
      selectedSymbol: null,
      setSelectedSymbol: (selectedSymbol) => set({ selectedSymbol }),
      selectedWatchlistId: null,
      setSelectedWatchlistId: (selectedWatchlistId) => set({ selectedWatchlistId }),
      activeTab: 1, // Default to Alerts tab
      setActiveTab: (activeTab) => set({ activeTab }),

      // Chart mode
      chartMode: false,
      setChartMode: (chartMode) => set({ chartMode }),
      toggleChartMode: () => set((state) => ({ chartMode: !state.chartMode })),

      // Alerts
      alerts: [],
      addAlert: (alert) => {
        let shown = false
        set((state) => {
          // [TVDIAG] Temporary diagnostic for Justin's "timeline fills up with
          // 100 and I stop getting new TradingView alerts". Logs the outcome of
          // every tradingview alert so we can see if it's gated, cleared,
          // deduped, or added-but-sorted-below-the-visible-100. Remove once the
          // root cause is confirmed.
          const tvDiag = alert.type === 'tradingview'
          // Signal/noise gate — unsubscribed alert types for non-flagged symbols
          // never hit the timeline. Unfiltered types (TradingView/catalyst/rss/mail)
          // always pass. See lib/alertFilter.ts.
          if (!shouldShowAlert(alert, state.flaggedSymbols, state.watchlists, state.alertSubscriptions)) {
            if (tvDiag) console.warn('[TVDIAG] DROPPED: subscription gate', { symbol: alert.symbol, msg: alert.message })
            return state
          }
          // Ambulance-chaser / class-action PR blacklist — applied CENTRALLY here
          // so every ingest path is covered (catalyst polling, the auditor, all
          // SignalR frames, newsHub), not just the two hooks that filtered inline.
          // That coverage gap is why $CAPR-style "securities fraud" catalyst PRs
          // kept slipping through. Fails open (shows the alert) if the regex is
          // empty/invalid. Scoped to news/catalyst/filing — see shouldBlacklistAlert.
          if (shouldBlacklistAlert(alert.type, alert.message, state.config.excludePrPatterns)) {
            if (tvDiag) console.warn('[TVDIAG] DROPPED: pr-blacklist', { symbol: alert.symbol, msg: alert.message })
            return state
          }
          // Opt-in per-symbol blocklist (admin-curated, pulled by
          // useRemoteSymbolBlocklist). Applied HERE rather than per-hook for the same
          // reason as the PR blacklist above: filtering in individual hooks is exactly
          // how blacklisted PRs kept reaching the timeline. One check covers all ten
          // alert types. Inert unless the user has turned it on, and fails open.
          if (isSymbolBlocked(alert.symbol, state.config.hideBlockedSymbols)) {
            if (tvDiag) console.warn('[TVDIAG] DROPPED: symbol-blocklist', { symbol: alert.symbol })
            return state
          }
          // Cleared-timeline floor — once the user clicks "Clear All Alerts",
          // anything older than that moment must NOT come back via the
          // auditor / polling backfills / Airtable replays. Real-time alerts
          // (timestamp ≈ now) pass; old backfilled ones get dropped.
          // Alerts with unresolvable timestamps also get dropped — those almost
          // always come from backfill paths missing a source date field, and
          // it's safer to lose a stray real-time alert than dump old items.
          if (state.clearedSince) {
            const ts = alert.timestamp instanceof Date
              ? alert.timestamp.getTime()
              : parseEt(alert.timestamp).getTime()
            if (isNaN(ts) || ts < state.clearedSince) {
              if (tvDiag) console.warn('[TVDIAG] DROPPED: cleared-floor', { symbol: alert.symbol, tsValid: !isNaN(ts), ts, clearedSince: state.clearedSince })
              return state
            }
          }
          // Dedup: matching dedupKeys is a positive signal (same source assigned
          // them deliberately). A MISMATCH is not a signal of uniqueness, though
          // — the polling fetch and the SignalR live frame for the same TX post
          // often have different IDs (SignalR falls back to Date.now() when the
          // server frame omits the id), so dedupKeys differ even when the alert
          // is the same. So we never short-circuit-false on dedupKey: a hit
          // returns true, a miss falls through to the normalized-message check.
          const normalizedNew = normalizeAlertMessage(alert.message)
          let tvDupMsg = ''
          let tvDupType = ''
          const isDuplicate = state.alerts.some(existing => {
            if (alert.dedupKey && existing.dedupKey && alert.dedupKey === existing.dedupKey) { if (tvDiag) { tvDupMsg = existing.message; tvDupType = existing.type } return true }
            // TradingView alerts legitimately REPEAT through the day — the same
            // setup firing again is a new, meaningful signal, not a duplicate.
            // Never collapse them on matching message (Justin confirmed via the
            // Admin Dashboard that the alerts arrive but were dropped as dupes).
            // True replays on reconnect are already filtered upstream by the
            // SignalR alert-id dedup set (tvAlertIdsRef), and the dedupKey check
            // above still guards an exact same-id re-add.
            if (alert.type === 'tradingview') return false
            if (existing.symbol !== alert.symbol || existing.type !== alert.type) return false
            // Exact-only after normalization. We used to also collapse on the
            // first 40 chars matching, but the normalizer already strips the
            // bracketed source prefixes + trailing ($price) catalyst suffix —
            // the prefix fallback's only effect now is risking false-collapse
            // on similar headlines (e.g. "Tesla Q1 earnings beat" vs "Tesla
            // Q1 earnings beat estimates 15%").
            const hit = normalizeAlertMessage(existing.message) === normalizedNew
            if (hit && tvDiag) { tvDupMsg = existing.message; tvDupType = existing.type }
            return hit
          })
          if (isDuplicate) {
            if (tvDiag) console.warn('[TVDIAG] DROPPED: duplicate', { symbol: alert.symbol, msg: alert.message, matchedMsg: tvDupMsg, matchedType: tvDupType })
            return state
          }
          if (typeof window !== 'undefined') {
            try { logAlert(alert, 'addAlert') } catch {}
          }
          // Sort by timestamp desc (newest first) so backfilled alerts land in
          // chronological order instead of arriving-group-by-type order.
          const sorted = sortAlertsByTimestampDesc([alert, ...state.alerts])
          if (tvDiag) {
            const idx = sorted.findIndex(a => a.id === alert.id)
            console.log('[TVDIAG] ADDED', { symbol: alert.symbol, sortIndex: idx, total: sorted.length, visibleInTop100: idx >= 0 && idx < 100, ts: alert.timestamp })
          }
          // Deleted — here or on another open copy of this login — so it loads
          // HIDDEN: still in the symbol's data ribbon, never back on the timeline.
          // Only the auditor used to check deletes, so the TradingView and startup
          // backfills put deleted alerts straight back after a reload.
          if (isDeletedAlert(alert, state.removedAlertKeys)) {
            if (tvDiag) console.warn('[TVDIAG] HIDDEN: deleted earlier', { symbol: alert.symbol })
            const hiddenAlertIds = new Set(state.hiddenAlertIds)
            hiddenAlertIds.add(alert.id)
            return { alerts: sorted.slice(0, 500), hiddenAlertIds }
          }
          shown = true
          return { alerts: sorted.slice(0, 500) }
        })
        return shown
      },
      addAlerts: (newAlerts) => set((state) => {
        // Apply the same subscription gate as addAlert, in bulk.
        let gated = newAlerts.filter(a =>
          shouldShowAlert(a, state.flaggedSymbols, state.watchlists, state.alertSubscriptions)
        )
        // Central ambulance-chaser blacklist (mirrors addAlert) — covers the
        // batch/backfill paths (auditor, Airtable/TX initial loads) too.
        gated = gated.filter(a =>
          !shouldBlacklistAlert(a.type, a.message, state.config.excludePrPatterns)
        )
        // Symbol blocklist, batch path (mirrors addAlert).
        gated = gated.filter(a => !isSymbolBlocked(a.symbol, state.config.hideBlockedSymbols))
        // Cleared-timeline floor — applied here too so backfill batches
        // (auditor / new-symbol-backfill / Airtable initial / TX initial)
        // can't drop pre-clear items into the timeline. Items with
        // unresolvable timestamps are dropped too (they're almost always
        // backfill items missing a source date).
        if (state.clearedSince) {
          const floor = state.clearedSince
          gated = gated.filter(a => {
            const ts = a.timestamp instanceof Date
              ? a.timestamp.getTime()
              : parseEt(a.timestamp).getTime()
            return !isNaN(ts) && ts >= floor
          })
        }
        if (gated.length === 0) return state
        // Batch dedup: same shape as addAlert — dedupKey match is a positive
        // signal, but a miss must fall through to the normalized message check
        // (polling vs SignalR for the same TX post can carry different
        // dedupKeys, but they still need to collapse).
        const existingDedupKeys = new Set<string>()
        const existingMsgKeys = new Set<string>()
        for (const a of state.alerts) {
          if (a.dedupKey) existingDedupKeys.add(a.dedupKey)
          existingMsgKeys.add(`${a.symbol}|${normalizeAlertMessage(a.message)}|${a.type}`)
        }
        const unique = gated.filter(a => {
          if (a.dedupKey && existingDedupKeys.has(a.dedupKey)) return false
          // TradingView alerts legitimately repeat — never message-dedup them
          // (mirrors addAlert). Only an exact dedupKey replay is dropped above.
          if (a.type === 'tradingview') return true
          return !existingMsgKeys.has(`${a.symbol}|${normalizeAlertMessage(a.message)}|${a.type}`)
        })
        if (unique.length === 0) return state
        const alerts = sortAlertsByTimestampDesc([...unique, ...state.alerts]).slice(0, 500)
        // Deleted earlier: kept for the ribbon, hidden from the timeline (see addAlert).
        const deleted = unique.filter(a => isDeletedAlert(a, state.removedAlertKeys))
        if (deleted.length === 0) return { alerts }
        const hiddenAlertIds = new Set(state.hiddenAlertIds)
        for (const a of deleted) hiddenAlertIds.add(a.id)
        return { alerts, hiddenAlertIds }
      }),
      markAlertRead: (id) => set((state) => ({
        alerts: state.alerts.map(a => a.id === id ? { ...a, read: true } : a)
      })),
      clearAlerts: () => {
        const at = Date.now()
        set({ alerts: [], hiddenAlertIds: new Set(), removedAlertKeys: new Set(), clearedSince: at })
        emitTimelineAction({ kind: 'clear', at })
      },
      removedAlertKeys: new Set(),
      clearedSince: null,
      hiddenAlertIds: new Set(),
      hideAlert: (id) => {
        const alert = get().alerts.find(a => a.id === id)
        set((state) => {
          const newHidden = new Set(state.hiddenAlertIds)
          newHidden.add(id)
          return { hiddenAlertIds: newHidden }
        })
        if (alert) emitTimelineAction({ kind: 'hide', keys: deletionKeys(alert) })
      },
      // Deleting in the TIMELINE is scoped to the timeline. It used to splice the
      // alert out of state.alerts — the same array the per-symbol data ribbon
      // reads from — so clearing your working queue also erased the symbol's
      // history. Justin: "TV alerts from previous close need to stay in the data
      // ribbon. When they are deleted from the timeline, they are removed from
      // the data ribbon."
      //
      // Those are two different panes with two different jobs. The timeline is a
      // queue you work down; the ribbon is the record for a symbol. So hide it
      // from the timeline (hiddenAlertIds, which AlertBar already filters on and
      // which persists) and leave the alert in place for the ribbon.
      removeAlert: (id) => {
        const alert = get().alerts.find(a => a.id === id)
        if (!alert) return

        // Record the deleted alert's keys — its dedupKey, and for everything but
        // TradingView the NORMALIZED symbol|type|message key (strips the
        // [Source]/form prefix so it matches the auditor's key computed from the
        // un-prefixed REST feed; a raw substring key silently missed TX +
        // filings). Persisted, so a reload does not forget. Justin: "every now
        // and then a Trade Exchange message or SEC filing will re-appear in the
        // timeline after I already deleted it."
        const keys = deletionKeys(alert)
        set((state) => {
          const hiddenAlertIds = new Set(state.hiddenAlertIds)
          hiddenAlertIds.add(id)
          return { hiddenAlertIds, removedAlertKeys: addRemovedKeys(state.removedAlertKeys, keys) }
        })
        emitTimelineAction({ kind: 'remove', keys })
      },

      applyRemoteTimeline: (msg) => set((state) => applyRemoteMessage(state, msg)),

      // Quotes
      quotes: {},
      updateQuote: (quote) => set((state) => ({
        quotes: { ...state.quotes, [quote.symbol]: quote }
      })),
      updateQuotes: (quotes) => set((state) => {
        const updated = { ...state.quotes }
        const prevCloses = state.prevCloses
        let changed = false
        quotes.forEach(q => {
          // Calculate changePercent if we have prevClose
          const prevClose = prevCloses[q.symbol]
          if (prevClose && prevClose > 0 && q.last > 0) {
            q.change = q.last - prevClose
            q.changePercent = ((q.last - prevClose) / prevClose) * 100
          }
          // Defensive: skip the re-render if only bid/ask drifted. The UI
          // doesn't show those columns and the watchlist table re-rendering
          // for every NBBO tick (across 1500+ subs) was saturating the main
          // thread. Last + change* are the only fields that affect render.
          const prev = updated[q.symbol]
          // Justin (Price Alerts Bug, again): a $4.72 lower alert fired with the
          // stock over $4.80. The snapshot is up to ~45s old on the server and
          // lands every 60s, so on a fast mover it was putting a minute-old
          // price over the live one — TC briefly believed the stock was back at
          // $4.71. A live print younger than this is always the better price.
          if (q.snapshot && prev && !prev.seeded && !prev.snapshot
              && Date.now() - new Date(prev.timestamp).getTime() < LIVE_QUOTE_WINS_MS) {
            return
          }
          if (prev
              && prev.last === q.last
              && prev.change === q.change
              && prev.changePercent === q.changePercent
              && prev.volume === q.volume
              // A seeded row replaced by a real quote with identical numbers is
              // still a change: it is the difference between "-" and "0.00%".
              && !!prev.seeded === !!q.seeded
              && !!prev.snapshot === !!q.snapshot) {
            return // bid/ask-only drift — skip
          }
          updated[q.symbol] = q
          changed = true
        })
        if (!changed) return state
        return { quotes: updated }
      }),

      // Previous closes
      prevCloses: {},
      setPrevCloses: (prevCloses) => set({ prevCloses }),

      // Price alert tracking
      triggeredPriceAlerts: new Set(),
      addTriggeredPriceAlert: (key) => set((state) => {
        const newSet = new Set(state.triggeredPriceAlerts)
        newSet.add(key)
        return { triggeredPriceAlerts: newSet }
      }),
      removeTriggeredPriceAlert: (key) => set((state) => {
        if (!state.triggeredPriceAlerts.has(key)) return {}
        const newSet = new Set(state.triggeredPriceAlerts)
        newSet.delete(key)
        return { triggeredPriceAlerts: newSet }
      }),
      clearTriggeredPriceAlerts: () => set({ triggeredPriceAlerts: new Set() }),

      // Watchlists
      watchlists: [
        { id: 'default', name: 'Main', symbols: [] }
      ],
      setWatchlists: (watchlists) => set((state) => {
        // Seed "all on" subscriptions for each incoming watchlist only on
        // first-time setup (hasMigratedSubs is false). Once migrated, trust
        // the user's explicit state — don't auto-add back types they turned
        // off just because a restore produced new UUIDs. Users can use
        // addWatchlist (explicit new list) to get auto-seeding for new rows.
        if (state.hasMigratedSubs) {
          return {
            watchlists,
            selectedWatchlistId: watchlists[0]?.id || null,
          }
        }
        const existing = new Set(state.alertSubscriptions.map(s => `${s.watchlistId}|${s.alertType}`))
        const additions: AlertSubscription[] = []
        for (const wl of watchlists) {
          for (const key of GATED_SUBSCRIPTION_KEYS) {
            if (!existing.has(`${wl.id}|${key}`)) {
              additions.push({ id: crypto.randomUUID(), alertType: key, watchlistId: wl.id, audioEnabled: true })
            }
          }
        }
        return {
          watchlists,
          selectedWatchlistId: watchlists[0]?.id || null,
          alertSubscriptions: additions.length > 0
            ? [...state.alertSubscriptions, ...additions]
            : state.alertSubscriptions,
        }
      }),
      addWatchlist: (name) => set((state) => {
        const id = crypto.randomUUID()
        // New watchlists default to subscribed to all gated alert types.
        const newSubs: AlertSubscription[] = GATED_SUBSCRIPTION_KEYS.map(alertType => ({
          id: crypto.randomUUID(),
          alertType,
          watchlistId: id,
          audioEnabled: true,
        }))
        return {
          watchlists: [...state.watchlists, { id, name, symbols: [] }],
          alertSubscriptions: [...state.alertSubscriptions, ...newSubs],
        }
      }),
      removeWatchlist: (id) => set((state) => ({
        watchlists: state.watchlists.filter(w => w.id !== id),
        // Clean up any subscriptions pointing at the removed watchlist.
        alertSubscriptions: state.alertSubscriptions.filter(s => s.watchlistId !== id),
      })),
      addSymbolToWatchlist: (watchlistId, symbol) => set((state) => ({
        // Defensive dedup — if the symbol is already on this watchlist, no-op.
        // Without this, a runaway drag-drop / repeated "copy to watchlist" /
        // any double-fired event could pile up dozens of identical rows.
        // Justin's laptop hit this with 50+ DXYZ rows on one watchlist.
        watchlists: state.watchlists.map(w => {
          if (w.id !== watchlistId) return w
          const upper = symbol.symbol.toUpperCase()
          if (w.symbols.some(s => s.symbol.toUpperCase() === upper)) return w
          return { ...w, symbols: [...w.symbols, symbol] }
        })
      })),
      removeSymbolFromWatchlist: (watchlistId, symbolName) => set((state) => ({
        watchlists: state.watchlists.map(w =>
          w.id === watchlistId
            ? { ...w, symbols: w.symbols.filter(s => s.symbol !== symbolName) }
            : w
        )
      })),
      updateSymbolInWatchlist: (watchlistId, symbol) => set((state) => ({
        watchlists: state.watchlists.map(w =>
          w.id === watchlistId
            ? { ...w, symbols: w.symbols.map(s => s.symbol === symbol.symbol ? symbol : s) }
            : w
        )
      })),

      // Write a price alert to EVERY watchlist the symbol appears on.
      //
      // The flagged list and the timeline both used to resolve a symbol to the
      // FIRST watchlist containing it and write only there. So an alert keyed in
      // from the flagged list landed on one list, and looking at any other list —
      // or unflagging, which takes the flagged view away — made it look lost.
      // Justin: "if the user later unflags that symbol, the price alerts are lost
      // even if the symbol is on a watch list. Please carry over the keyed in
      // price alerts to that symbol on every watch list it appears on."
      //
      // One atomic update rather than a loop of updateSymbolInWatchlist, so this
      // is a single render and a single sync push. Lists without the symbol are
      // returned untouched so their object identity is preserved.
      //
      // EVERYWHERE includes the standalone copy. It used to touch watchlists
      // only, so a symbol holding a standalone alert as well (ARAI, 11/13) could
      // never have that level cleared — not by the 5s auto-clear, not by the
      // box — and it re-fired on every print. See lib/priceAlertHome.
      setPriceAlertEverywhere: (symbol, field, value) => set((state) => {
        const watchlists = state.watchlists.map(w =>
          w.symbols.some(s => s.symbol === symbol)
            ? { ...w, symbols: w.symbols.map(s => s.symbol === symbol ? { ...s, [field]: value } : s) }
            : w
        )
        const sa = state.standaloneAlerts[symbol]
        if (!sa) return { watchlists }
        const nextSa = { ...sa, [field]: value }
        const standaloneAlerts = { ...state.standaloneAlerts }
        if (nextSa.upperAlert == null && nextSa.lowerAlert == null) delete standaloneAlerts[symbol]
        else standaloneAlerts[symbol] = nextSa
        return { watchlists, standaloneAlerts }
      }),
      // Justin (9/23) wants the upper/lower boxes on EVERY timeline alert with a
      // symbol, not just price alerts — "increase the usage of TC based price
      // alerts and increase efficiency when things are moving fast".
      //
      // The catch: usePriceAlerts only evaluates alerts that live on a watchlist
      // ENTRY, and setPriceAlertEverywhere above only touches watchlists already
      // holding the symbol. So on a scanner hit for an untracked symbol — exactly
      // the case this feature is for — the boxes would accept a number and then
      // silently never fire.
      //
      // So if the symbol is not tracked anywhere, add it to the selected
      // watchlist (falling back to the first) along with the alert. Setting a
      // price alert on a symbol IS starting to track it; doing less would be a
      // control that quietly does nothing.
      //
      // Returns the watchlist name when it had to add the symbol, so the caller
      // can say so. Silent growth is how a list ends up with 50 rows nobody
      // remembers adding.
      setPriceAlertFromTimeline: (symbol, field, value) => {
        const state = get()
        const already = state.watchlists.some(w => w.symbols.some(s => s.symbol === symbol))
        if (already) {
          state.setPriceAlertEverywhere(symbol, field, value)
          return null
        }
        // NOT on a watchlist. Store the alert on its own rather than adding the
        // symbol to a list the user never chose.
        //
        // This used to append the symbol to selectedWatchlistId, because
        // usePriceAlerts only walked watchlists and an alert held nowhere would
        // never be evaluated. That hook now reads standaloneAlerts too, so the
        // alert fires without touching anyone's lists — which is what Justin
        // asked for, and it also removes the silent-growth path entirely
        // (PriceAlertInput commits on every blur, so a bare focus-and-leave was
        // enough to add a symbol).
        const prev = state.standaloneAlerts[symbol] ?? { upperAlert: null, lowerAlert: null }
        const next = { ...prev, [field]: value }
        if (next.upperAlert == null && next.lowerAlert == null) {
          // Nothing left to watch — drop the entry rather than accumulate empties.
          const rest = { ...state.standaloneAlerts }
          delete rest[symbol]
          set({ standaloneAlerts: rest })
          return null
        }
        set({ standaloneAlerts: { ...state.standaloneAlerts, [symbol]: next } })
        return null
      },
      standaloneAlerts: {},
      watchlistsUpdatedAt: 0,
      reorderWatchlists: (orderedIds) => set((state) => ({
        config: { ...state.config, watchlistOrder: orderedIds }
      })),

      // Flagged symbols
      flaggedSymbols: new Set(),
      toggleFlag: (symbol) => set((state) => {
        const newFlags = new Set(state.flaggedSymbols)
        if (newFlags.has(symbol)) {
          newFlags.delete(symbol)
        } else {
          newFlags.add(symbol)
        }
        return { flaggedSymbols: newFlags }
      }),
      isFlagged: (symbol) => get().flaggedSymbols.has(symbol),

      // Favorited sectors/themes (persisted). Cap at 10; adding past the cap
      // is a no-op so the ★ simply won't toggle on (surfaced in the UI).
      favoriteThemes: [],
      toggleFavoriteTheme: (key) => set((state) => {
        if (state.favoriteThemes.includes(key)) {
          return { favoriteThemes: state.favoriteThemes.filter(k => k !== key) }
        }
        if (state.favoriteThemes.length >= 10) return state
        return { favoriteThemes: [...state.favoriteThemes, key] }
      }),

      // Config
      config: defaultConfig,
      updateConfig: (updates) => set((state) => ({
        config: { ...state.config, ...updates }
      })),

      // Scanner alerts
      scannerAlerts: [],
      addScannerAlert: (alert) => set((state) => {
        // Update existing or add new (same symbol + session = update)
        const existingIndex = state.scannerAlerts.findIndex(
          a => a.symbol === alert.symbol && a.session === alert.session
        )
        if (existingIndex >= 0) {
          const updated = [...state.scannerAlerts]
          updated[existingIndex] = alert
          return { scannerAlerts: updated }
        }
        // Add new, keep max 500
        return { scannerAlerts: [alert, ...state.scannerAlerts].slice(0, 500) }
      }),
      clearScannerAlerts: () => set({ scannerAlerts: [] }),

      // Alert subscriptions
      alertSubscriptions: [],
      hasMigratedSubs: false,
      addAlertSubscription: (alertType, watchlistId) => set((state) => {
        // Check if already exists
        const exists = state.alertSubscriptions.some(
          s => s.alertType === alertType && s.watchlistId === watchlistId
        )
        if (exists) return state

        return {
          alertSubscriptions: [
            ...state.alertSubscriptions,
            {
              id: crypto.randomUUID(),
              alertType,
              watchlistId,
              audioEnabled: true,
            }
          ]
        }
      }),
      removeAlertSubscription: (id) => set((state) => ({
        alertSubscriptions: state.alertSubscriptions.filter(s => s.id !== id)
      })),
      toggleAlertSubscriptionAudio: (id) => set((state) => ({
        alertSubscriptions: state.alertSubscriptions.map(s =>
          s.id === id ? { ...s, audioEnabled: !s.audioEnabled } : s
        )
      })),
    }),
    {
      name: 'trade-companion-storage',
      // Skips writes that change nothing — see lib/dedupedStorage for the
      // cross-window race this closes. Throwing when localStorage is absent
      // (SSR) leaves persist inert, which is what the default storage did.
      storage: createJSONStorage(() => {
        if (typeof localStorage === 'undefined') throw new Error('no localStorage')
        return dedupedLocalStorage
      }),
      partialize: (state) => ({
        watchlists: state.watchlists,
        flaggedSymbols: Array.from(state.flaggedSymbols), // Convert Set for storage
        config: state.config,
        selectedWatchlistId: state.selectedWatchlistId,
        // alerts and hiddenAlertIds are deliberately NOT persisted.
        //
        // Justin ("TC Bootup Backfill"): "I want to start from scratch on the
        // Alerts timeline when someone opens up TC on a fresh reboot."
        //
        // Persisting them is what made the backfill look broken. His store was
        // restoring ~365 old alerts with 364 of them hidden, so the timeline
        // showed 1 row; the backfill then fetched correctly, built the right
        // alerts, and addAlerts dropped every one as a duplicate of something
        // already there but invisible. Verified: the backfill reports
        // "applied" while the user sees nothing.
        //
        // Neither set was ever pruned either, so both grew without bound and
        // the dedup window stretched across months.
        //
        // The timeline is now rebuilt on every load from the three sources he
        // asked for — webhooks, 40% Scan and Catalyst PRs — which is what
        // "start from scratch" means and removes the conflict entirely.
        scannerAlerts: state.scannerAlerts,
        // Persisted so a reload does not forget what the user deleted — without
        // this the auditor re-injects them on the next poll.
        removedAlertKeys: Array.from(state.removedAlertKeys),
        alertSubscriptions: state.alertSubscriptions,
        // Flagged-only price alerts live here now; losing them on reload would
        // be worse than the watchlist-add behaviour they replaced.
        standaloneAlerts: state.standaloneAlerts,
        watchlistsUpdatedAt: state.watchlistsUpdatedAt,
        hasMigratedSubs: state.hasMigratedSubs,
        favoriteThemes: state.favoriteThemes,
        // clearedSince intentionally NOT persisted — Justin: "they are gone
        // until a reboot." On reload the gate resets so today's full history
        // is available again via backfill.
        // quotes intentionally NOT persisted — ephemeral real-time data
      // persisting quotes caused localStorage writes every 250ms, blocking main thread
      }),
      onRehydrateStorage: () => (state) => {
        // Convert flaggedSymbols back to Set after rehydration
        if (state && Array.isArray(state.flaggedSymbols)) {
          state.flaggedSymbols = new Set(state.flaggedSymbols as unknown as string[])
        }
        // hiddenAlertIds is no longer persisted, but a store written by an
        // older build still has the array in localStorage. Drop it rather than
        // rehydrating, or the first load after upgrading would keep hiding the
        // very alerts the backfill just restored.
        if (state) state.hiddenAlertIds = new Set()
        if (state) state.alerts = []
        // Same for removedAlertKeys — the auditor reads this to avoid re-adding
        // alerts the user deleted, so it has to survive a reload.
        if (state && Array.isArray(state.removedAlertKeys)) {
          state.removedAlertKeys = new Set(state.removedAlertKeys as unknown as string[])
        }
        // One-time cleanup: dedup any accumulated duplicate symbols within
        // each watchlist. Justin saw 50+ identical rows for DXYZ on one list,
        // most likely from a runaway drag-drop or repeated "copy to watchlist"
        // before addSymbolToWatchlist had a dedup guard. Keep first
        // occurrence (preserves any per-symbol notes/alerts on that entry).
        if (state && Array.isArray(state.watchlists)) {
          for (const wl of state.watchlists) {
            if (!Array.isArray(wl.symbols)) continue
            const seen = new Set<string>()
            const deduped = []
            for (const s of wl.symbols) {
              const key = s.symbol?.toUpperCase()
              if (!key || seen.has(key)) continue
              seen.add(key)
              deduped.push(s)
            }
            if (deduped.length !== wl.symbols.length) {
              console.log(`Watchlist "${wl.name}": deduped ${wl.symbols.length} → ${deduped.length} symbols`)
              wl.symbols = deduped
            }
          }
        }
        // One-time pre-Phase-1 migration. Gated on hasMigratedSubs so that
        // "user turned everything off" (empty subs by choice) is preserved
        // across reloads instead of re-seeded (Justin's bug).
        //
        // Backfill: older builds didn't persist hasMigratedSubs. For existing
        // users (watchlists already populated OR config.userKey set), treat
        // undefined as "already migrated" — their subs are whatever they are,
        // don't touch. Only truly-fresh browsers (no watchlists, no userKey)
        // with empty subs are eligible to seed.
        if (state) {
          const looksExistingUser =
            (Array.isArray(state.watchlists) && state.watchlists.some(w => w.id !== 'default' || w.symbols.length > 0))
            || !!state.config?.userKey
            || (Array.isArray(state.alerts) && state.alerts.length > 0)

          const shouldSeed =
            !state.hasMigratedSubs
            && !looksExistingUser
            && Array.isArray(state.watchlists) && state.watchlists.length > 0
            && (!Array.isArray(state.alertSubscriptions) || state.alertSubscriptions.length === 0)

          if (shouldSeed) {
            const additions: AlertSubscription[] = []
            for (const wl of state.watchlists) {
              for (const key of GATED_SUBSCRIPTION_KEYS) {
                additions.push({ id: crypto.randomUUID(), alertType: key, watchlistId: wl.id, audioEnabled: true })
              }
            }
            state.alertSubscriptions = additions
          }
          state.hasMigratedSubs = true
        }
      },
    }
  )
)

// One home per price alert, and an immediate reset when a level goes away.
// Runs on every change to watchlists or standalone alerts, from whatever
// source — a local edit, a symbol added to a list, an update from another
// window or another computer. See lib/priceAlertHome. Each pass leaves nothing
// for the next to do, so it settles in one step.
function normalizePriceAlerts() {
  const st = useStore.getState()
  const folded = foldStandaloneIntoWatchlists(st.watchlists, st.standaloneAlerts)
  if (folded) useStore.setState(folded)
  const after = useStore.getState()
  const stale = staleTriggeredKeys(after.triggeredPriceAlerts, after.watchlists, after.standaloneAlerts)
  if (stale.length > 0) {
    const next = new Set(after.triggeredPriceAlerts)
    for (const k of stale) next.delete(k)
    useStore.setState({ triggeredPriceAlerts: next })
  }
}
useStore.subscribe((state, prev) => {
  if (state.watchlists !== prev.watchlists || state.standaloneAlerts !== prev.standaloneAlerts) normalizePriceAlerts()
})
// Once for what was already saved in this browser (his had AIMD and HUBC).
normalizePriceAlerts()

// Stamp every local change to the price-alert state. A change that already
// carries a new stamp came from another window via useCrossWindowSync and keeps
// that window's stamp.
useStore.subscribe((state, prev) => {
  if ((state.watchlists !== prev.watchlists || state.standaloneAlerts !== prev.standaloneAlerts)
      && state.watchlistsUpdatedAt === prev.watchlistsUpdatedAt) {
    useStore.setState({ watchlistsUpdatedAt: Math.max(Date.now(), prev.watchlistsUpdatedAt + 1) })
  }
})
