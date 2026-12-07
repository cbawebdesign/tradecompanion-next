// Quote types
export interface Quote {
  symbol: string
  bid: number
  ask: number
  last: number
  volume: number
  change: number
  changePercent: number
  timestamp: Date
  /**
   * True when `last` is only the previous close standing in for a real quote
   * (usePrevCloses seeds these so a row is not blank on load). Such a row has
   * changePercent 0 because the change is UNKNOWN, not because the stock is
   * flat — the table shows "-" for these and a real 0.00% for everything else.
   */
  seeded?: boolean
  /**
   * True when this price came from the REST snapshot (useQuoteSnapshot) rather
   * than a websocket print. The snapshot can be a minute old, so it never
   * replaces a fresh live price and never fires a price alert.
   */
  snapshot?: boolean
}

// Alert types
export interface Alert {
  id: string
  symbol: string
  message: string
  type: 'price' | 'filing' | 'news' | 'catalyst' | 'trade_exchange' | 'scanner' | 'tweet' | 'tradingview' | 'rss' | 'mail'
  color: string
  timestamp: Date
  read: boolean
  url?: string
  dedupKey?: string  // explicit dedup key from source (e.g., filing dcn, tweet id, catalyst saveTime)
  source?: string    // which hook/source created this alert
}

export interface PriceAlert {
  symbol: string
  upperBound: number | null
  lowerBound: number | null
  enabled: boolean
}

// Watchlist types
export interface WatchlistSymbol {
  symbol: string
  upperAlert: number | null
  lowerAlert: number | null
  notes: string
}

export interface Watchlist {
  id: string
  name: string
  symbols: WatchlistSymbol[]
}

// Filing types
export interface Filing {
  id: string
  symbol: string
  title: string
  type: string
  url: string
  timestamp: Date
  summary?: string
}

// Trade Exchange types
export interface TradeExchangePost {
  id: string
  symbol: string
  user: string
  message: string
  timestamp: Date
}

// Catalyst types
export interface Catalyst {
  symbol: string
  type: string
  description: string
  timestamp: Date
}

// TradingView Alert
export interface TradingViewAlert {
  id: string
  symbol: string
  message: string
  timestamp: Date
}

// Scanner Alert types
export type ScannerSession = 'PRE' | 'MKT' | 'AH' | 'ON'
export type ScannerBucket = 'NANO' | 'MICRO' | 'SMALL' | 'MID' | 'LARGE' | 'MEGA' | 'UNKNOWN'

export interface ScannerAlert {
  symbol: string
  pctChange: number
  price: number
  prevClose: number
  session: ScannerSession
  bucket: ScannerBucket | null
  timestamp: string
}

// Theme type
export type AppTheme = 'dark' | 'blue' | 'wallst' | 'crimson' | 'nebula'

// Config types
export interface AppConfig {
  tradingViewId: string
  apiKey: string
  hubUrl: string
  // Global audio switch (timeline header speaker button).
  audioEnabled: boolean
  // Legacy field, still written to the server doc for older builds. The new
  // audio system speaks only what the rules say (lib/audioRules); unused here.
  ttsEnabled: boolean
  alertBarHeight: number
  alertBarHeightPercent: number  // 10-60, % of viewport height; preferred over alertBarHeight
  watchlistSplitPercent: number
  flaggedListSplitPercent: number  // independent split for the Flagged Symbols view
  marketCapMin: number
  marketCapMax: number
  theme: AppTheme
  grokApiKey: string
  userKey: string
  newsApiKey: string
  excludeFilings: string  // pipe-separated form types to exclude (e.g. "SC 13G|4|D")
  excludePrPatterns: string  // pipe-separated regex alternation for ambulance-chaser / class-action PR blacklist (empty = use default)
  filteredPrPositive: string  // comma=OR, &=AND, !=NOT, *=wildcard
  filteredPrNegative: string
  showAllTradeExchange: boolean  // show unfiltered trade exchange posts
  xShowAllTweets: string  // pipe-separated Twitter usernames whose tweets always pass (e.g. "nolimitgains|citrini7|theshortbear")
  bannedScannerSymbols: string  // pipe/comma/space-separated tickers to hide from the 40%+ gainer scanner (e.g. "BABA|NIO" China names)
  // Opt-in: hide every alert for any symbol on the admin-curated blocklist
  // (GET /api/tcadmin/symbol-blocklist). Unlike bannedScannerSymbols, which is
  // per-user free text and scanner-only, this is one shared list applied across
  // all alert types. Defaults off; see lib/symbolBlocklist.ts.
  hideBlockedSymbols?: boolean
  ahkEnabled: boolean
  ahkUrl: string  // local companion server URL (e.g. http://localhost:9876)
  // Per-category audio switches (Press Releases, Filings, …). A missing key
  // means on. Rides the webConfig blob, so it follows the user between devices.
  audioCategories?: Partial<Record<import('@/lib/audioRules').AudioCategory, boolean>>
  // "Pause audio" (timeline header) until this time (ms). Shared by this
  // computer's windows, deliberately NOT synced to other devices.
  audioPausedUntil?: number | null
  /** Stocks whose halt alerts are muted for the rest of the ET day — lib/haltMute. Syncs. */
  mutedHalts?: { date: string; symbols: string[] } | null
  // Per-list sort persistence (Justin: sort survives navigation)
  watchlistSort?: { col: 'symbol' | 'change' | null; dir: 'asc' | 'desc' }
  flaggedSort?: { col: 'symbol' | 'last' | 'changePercent' | null; dir: 'asc' | 'desc' }
  // Themes starred from the theme popup, shown as pills on the Flagged list.
  // Kept in config on purpose: config rides the webConfig blob, so this
  // persists, syncs to the server and follows him to another device with no
  // extra plumbing — and crosses to pop-out windows with the rest of config.
  starredThemes?: string[]
  // Library tab (lib/library.ts): saved items, what's been cleared, and the
  // toolbar tags. In config for the same reason as starredThemes — it rides
  // the webConfig blob, so it follows the login and syncs live to every open
  // session and pop-out.
  library?: import('@/lib/library').LibraryState
  // Per-list column width persistence (column key → px width)
  watchlistColumnWidths?: Record<string, number>
  flaggedColumnWidths?: Record<string, number>
  // Watchlist dropdown display order (array of watchlist IDs).
  // If absent, watchlists are shown in their creation order.
  watchlistOrder?: string[]
  // Per-type subscription settings for flagged symbols. Mirrors the per-
  // watchlist subscription UX. Justin (5/21): flagging a symbol should
  // ensure its alerts arrive even if the symbol isn't on a subscribed
  // watchlist. Default is all-on so the UX matches the historical "flag
  // means I want to see everything for this symbol" behavior.
  flaggedAlertSubscriptions?: Record<string, { enabled: boolean; audioEnabled: boolean }>
}

// SignalR connection state
export type ConnectionState = 'connecting' | 'connected' | 'reconnecting' | 'disconnected'

// Alert subscription types (which alerts to receive)
export type AlertType = 'PRs' | 'Filings' | 'X' | 'FilteredPRs' | 'TradeExchange' | 'TradeExchangeFiltered' | 'AfternoonBreakout' | 'TradingViewWebhooks'

export interface AlertSubscription {
  id: string
  alertType: AlertType
  watchlistId: string
  audioEnabled: boolean
}
