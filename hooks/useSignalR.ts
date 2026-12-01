"use client"

import { useEffect, useRef, useCallback } from 'react'
import { HubConnection, HubConnectionBuilder, HubConnectionState } from '@microsoft/signalr'
import { useStore } from '@/store/useStore'
import { proxyUrl } from '@/lib/proxyUrl'
import { handleAlertAudio } from '@/lib/alertAudio'
import { isFilteredPrMatch } from '@/lib/filteredPr'
import { buildExcludePrRegex, isBlacklistedPr } from '@/lib/excludePrPatterns'
import { catalystConfirmer, buildConfirmedAlert } from '@/lib/catalystConfirmer'
import { prevMarketCloseISO } from '@/lib/marketCalendar'
import type { Alert, Quote } from '@/types'
import { alertTypeColorHex } from '@/lib/alertTypeColor'
import { parseTvPayload, isTvSymbol } from '@/lib/tvPayload'
import { tvBackfillIdentities } from '@/lib/tvBackfillIdentities'
import { notifyRemoteUserState, requestUserStateCatchUp } from '@/hooks/useCosmosSync'
import { timelineSyncConnected, handleTimelineSyncMessage } from '@/lib/timelineSyncClient'
import { etDateString, parseEt } from '@/lib/etTime'

interface NegotiateResult {
  url: string
  accessToken: string
}

const TOKEN_REFRESH_MS = 40 * 60 * 1000    // 40 minutes (tokens expire ~45 min)
/** Restart backoff once the library's own reconnect has given up. */
const RESTART_MIN_MS = 5_000
const RESTART_MAX_MS = 60_000
/** At most one timeline re-check a minute from focus / wake. */
const FOCUS_HELLO_MS = 60_000
const STALE_QUOTE_MS = 3 * 60 * 1000       // 3 minutes — re-sub if no update
const STALE_CHECK_INTERVAL_MS = 30 * 1000   // check every 30 seconds
const QUOTE_BATCH_FLUSH_MS = 250            // flush quote buffer every 250ms

/**
 * The identity this connection is bound to, used by SignalR's Clients.User.
 *
 * config.userKey is the TC login username (LoginGate sets it from the
 * authenticated username, lowercased) — the same string a personal webhook key
 * is registered against, which is what lets the worker deliver a personal
 * webhook to its owner instead of to everyone.
 *
 * tradingViewId is kept only as a fallback for a client that has a TradingView
 * id configured but has not logged in; it is null on every account today.
 * 'anonymous' is the last resort, and a connection bound to it will not receive
 * anyone's personal webhooks — which is the correct outcome for a session we
 * cannot attribute to a user.
 */
function signalRUserId(cfg: { userKey?: string; tradingViewId?: string }): string {
  return (cfg.userKey || '').trim().toLowerCase()
    || (cfg.tradingViewId || '').trim()
    || 'anonymous'
}

async function negotiate(baseUrl: string, userId: string): Promise<NegotiateResult> {
  // Remove trailing /api/ if present, then add /api/negotiate
  const trimmedUrl = baseUrl.replace(/\/api\/?$/, '').replace(/\/$/, '')
  const url = `${trimmedUrl}/api/negotiate?userId=${encodeURIComponent(userId)}`

  console.log('SignalR: Negotiating at', url)
  const response = await fetch(proxyUrl(url))

  if (!response.ok) {
    throw new Error(`Negotiate failed: ${response.status} ${response.statusText}`)
  }

  const data = await response.json()
  console.log('SignalR: Negotiate success, got URL:', data.url || data.Url)

  return {
    url: data.url || data.Url,
    accessToken: data.accessToken || data.AccessToken
  }
}

/**
 * Build a TradingView alert from a raw record.
 *
 * Used by BOTH the live SignalR frame and the startup backfill — they carry
 * the same shape, and having two copies of this parsing was why backfilled
 * alerts never matched the live ones.
 */
function buildTvAlert(data: any): Alert {
  const alertId = data.id || data.Id || ''

  // The worker stores the POST body verbatim, so this may be plain text or a
  // JSON object. parseTvPayload handles both and is shared with the per-symbol
  // panes, which were rendering the raw JSON string for the same reason.
  const payload = parseTvPayload(data.raw_text || data.rawText || '')
  const rawText = payload.text

  // Extract symbol from first word, strip $ cashtag prefix (same as legacy TradingView.cs).
  // Accept, besides standard 1-5 letter tickers:
  //   - crypto pairs   BTCUSD / ETHUSD / SOLUSDT  (USD/USDT/USDC/PERP suffix)
  //   - futures        ES1! / NQ1! / CL1! / ZN1!  (letters + optional digits + "!")
  // Justin tracks these in TradingView and clicks the alert to load the chart;
  // the old /^[A-Z]{1,5}$/ rejected them, so the symbol came through empty/unclickable.
  const firstWord = (rawText.split(' ')[0] || '').replace(/^\$/, '').toUpperCase()
  // A symbol named outright in the body wins — the bot knows the ticker, and
  // "AAPL-Report-url" parses to nothing by leading-word rules. Falls back to
  // the first word so every plain-text alert resolves exactly as before.
  const symbol = payload.symbol || (isTvSymbol(firstWord) ? firstWord : '')

  return {
    id: crypto.randomUUID(),
    dedupKey: `tv:${alertId || Date.now()}`,
    source: 'useSignalR:tradingViewAlertRaw',
    symbol,
    message: rawText || JSON.stringify(data),
    type: 'tradingview',
    color: alertTypeColorHex('tradingview'),
    timestamp: data.received_utc ? parseEt(data.received_utc) : new Date(),
    read: false,
    // Makes the row clickable and routes it through TC's popup like every
    // other alert url. Omitted entirely for plain text, which carries none.
    ...(payload.url ? { url: payload.url } : {}),
  }
}

export function useSignalR() {
  const connectionRef = useRef<HubConnection | null>(null)
  const subscribedSymbolsRef = useRef<string>('') // track what we've subscribed to
  const watchlistsRef = useRef(useStore.getState().watchlists)
  const flaggedRef = useRef(useStore.getState().flaggedSymbols)

  // Token refresh: store latest negotiate result so accessTokenFactory returns fresh token
  const negotiateRef = useRef<NegotiateResult | null>(null)

  // TradingView alert dedup: track alert IDs from Cosmos to prevent replay on reconnect
  const tvAlertIdsRef = useRef<Set<string>>(new Set())
  // Set once the connection handler defines the backfill; onreconnected is
  // registered before that point, so it reaches it through this ref.
  const tvBackfillRef = useRef<((reason: string) => Promise<void>) | null>(null)

  // Stale quote detection: track last update time per symbol
  const quoteTimestampsRef = useRef<Map<string, number>>(new Map())

  // Quote batching: buffer incoming quotes and flush periodically
  const quoteBatchRef = useRef<Quote[]>([])
  const quoteBatchTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null)

  const {
    config,
    setConnectionState,
    addAlert,
    addAlerts,
    addScannerAlert,
    updateQuotes,
    watchlists,
    flaggedSymbols
  } = useStore()

  // Keep refs in sync
  const configRef = useRef(config)
  configRef.current = config
  watchlistsRef.current = watchlists
  flaggedRef.current = flaggedSymbols

  // Batched quote updater — accumulates quotes and flushes every 250ms
  const flushQuoteBatch = useCallback(() => {
    if (quoteBatchRef.current.length === 0) return
    const batch = quoteBatchRef.current
    quoteBatchRef.current = []
    quoteBatchTimerRef.current = null

    // Update stale-quote timestamps
    const now = Date.now()
    batch.forEach(q => quoteTimestampsRef.current.set(q.symbol, now))

    updateQuotes(batch)
  }, [updateQuotes])

  const batchQuoteUpdate = useCallback((quotes: Quote[]) => {
    quoteBatchRef.current.push(...quotes)
    if (!quoteBatchTimerRef.current) {
      quoteBatchTimerRef.current = setTimeout(flushQuoteBatch, QUOTE_BATCH_FLUSH_MS)
    }
  }, [flushQuoteBatch])

  // Subscribe to quotes for all watchlist symbols AND flagged symbols
  // Stable identity — reads from refs, no deps that change on every render
  const subscribeToQuotes = useCallback(async () => {
    const connection = connectionRef.current
    if (!connection || connection.state !== HubConnectionState.Connected) return

    // Combine watchlist symbols and flagged symbols
    const watchlistSymbols = watchlistsRef.current.flatMap(w => w.symbols.map(s => s.symbol))
    const flaggedArray = Array.from(flaggedRef.current)
    const allSymbols = [...watchlistSymbols, ...flaggedArray]
    const uniqueSymbols = Array.from(new Set(allSymbols)).sort()

    // Skip if already subscribed to exactly these symbols
    const symbolKey = uniqueSymbols.join(',')
    if (symbolKey === subscribedSymbolsRef.current) return
    subscribedSymbolsRef.current = symbolKey

    console.log('SignalR: Subscribing to', uniqueSymbols.length, 'symbols')

    // Subscribe in small parallel chunks. When Azure flaps mid-burst the
    // connection drops and every in-flight SubL1 rejects simultaneously
    // (Justin's flood of "Invocation canceled" errors). Chunking limits the
    // damage to one chunk's worth and the post-reconnect re-subscribe picks
    // up the rest.
    const CHUNK_SIZE = 25
    const CHUNK_DELAY_MS = 50
    for (let i = 0; i < uniqueSymbols.length; i += CHUNK_SIZE) {
      // Bail out if connection state changed during the loop (e.g. dropped).
      if (connection.state !== HubConnectionState.Connected) break
      const chunk = uniqueSymbols.slice(i, i + CHUNK_SIZE)
      await Promise.all(
        chunk.map(symbol =>
          connection.invoke('SubL1', symbol).catch(err => {
            // Connection-closed errors are expected during reconnect — the
            // auto-reconnect logic re-subscribes on connect. Don't spam.
            const msg = String(err?.message || '')
            if (msg.includes('Invocation canceled') || msg.includes('connection being closed')) return
            console.error('Failed to subscribe to', symbol, err)
          })
        )
      )
      if (i + CHUNK_SIZE < uniqueSymbols.length) {
        await new Promise(r => setTimeout(r, CHUNK_DELAY_MS))
      }
    }
  }, [])

  // Initialize connection
  useEffect(() => {
    if (!config.hubUrl) {
      console.log('SignalR: Missing hubUrl - go to Settings to configure')
      return
    }

    let cancelled = false
    let restartTimer: ReturnType<typeof setTimeout> | null = null
    let restartDelay = RESTART_MIN_MS
    let restartNow: (why: string) => void = () => {}
    let lastFocusHello = 0
    let tokenRefreshTimer: ReturnType<typeof setInterval> | null = null
    let staleQuoteTimer: ReturnType<typeof setInterval> | null = null

    async function connect() {
      try {
        setConnectionState('connecting')

        let connection: HubConnection

        // Check if this is a local hub (localhost) or Azure SignalR (requires negotiate)
        const isLocalHub = config.hubUrl.includes('localhost') || config.hubUrl.includes('127.0.0.1')

        if (isLocalHub) {
          // Direct connection to local hub (e.g., http://localhost:5000/lxhub)
          console.log('SignalR: Connecting directly to local hub:', config.hubUrl)
          connection = new HubConnectionBuilder()
            .withUrl(config.hubUrl)
            .withAutomaticReconnect([0, 2000, 10000, 30000])
            .build()
        } else {
          // Azure SignalR - use negotiate endpoint
          negotiateRef.current = await negotiate(config.hubUrl, signalRUserId(config))

          if (cancelled) return

          connection = new HubConnectionBuilder()
            .withUrl(negotiateRef.current.url, {
              // Dynamic token factory — reads from ref so token refresh works on reconnect
              accessTokenFactory: () => negotiateRef.current?.accessToken || ''
            })
            .withAutomaticReconnect([0, 2000, 10000, 30000])
            .build()

          // Token refresh: re-negotiate every 40 minutes to prevent expiry disconnects
          tokenRefreshTimer = setInterval(async () => {
            try {
              const fresh = await negotiate(config.hubUrl, signalRUserId(config))
              negotiateRef.current = fresh
              console.log('SignalR: Token refreshed (next reconnect will use new token)')
            } catch (e) {
              console.error('SignalR: Token refresh failed', e)
            }
          }, TOKEN_REFRESH_MS)
        }

        connectionRef.current = connection

        // Connection state handlers
        connection.onreconnecting(async () => {
          console.log('SignalR: Reconnecting...')
          setConnectionState('reconnecting')
          // Re-negotiate on reconnect attempt so the token is fresh
          if (!isLocalHub) {
            try {
              const fresh = await negotiate(config.hubUrl, signalRUserId(config))
              negotiateRef.current = fresh
              console.log('SignalR: Re-negotiated token for reconnect')
            } catch (e) {
              console.error('SignalR: Re-negotiate on reconnect failed', e)
            }
          }
        })

        // Everything a socket that was down has to catch up on. Shared by the
        // library's own reconnect and by our restart after it gives up.
        const catchUp = async (reason: string) => {
          // Re-subscribe to alert triggers for local hub
          if (isLocalHub) {
            try {
              await connection.invoke('SubAlertTriggers')
              console.log('SignalR: Re-subscribed to alert triggers')
            } catch (e) {
              console.log('SignalR: SubAlertTriggers failed on reconnect', e)
            }
          }
          // Force re-subscribe to quotes
          subscribedSymbolsRef.current = ''
          subscribeToQuotes()

          // Catch up on anything the socket missed while it was down. For a
          // 24/7 user this is the only time the TV backfill ever runs again
          // after the tab was first opened.
          tvBackfillRef.current?.(reason)
          // And the timeline: deletes / clears made on another open copy while
          // this one slept went into the gap. Any running copy answers.
          timelineSyncConnected(reason)
          // Same for live sync: a save made on another computer while this
          // socket was down sent its "userStateChanged" into the gap.
          requestUserStateCatchUp()
        }

        connection.onreconnected(async () => {
          console.log('SignalR: Reconnected')
          setConnectionState('connected')
          restartDelay = RESTART_MIN_MS
          await catchUp('reconnect')
        })

        // The library retries four times over ~42s, then gives up for good —
        // a laptop asleep for a minute came back with a dead socket: no live
        // alerts and no timeline sync until a refresh. Keep trying, backing off
        // to once a minute, and try at once when the computer wakes or the
        // network comes back (see the listeners below).
        restartNow = (why: string) => {
          if (cancelled || connection.state !== HubConnectionState.Disconnected) return
          if (restartTimer) { clearTimeout(restartTimer); restartTimer = null }
          restartTimer = setTimeout(async () => {
            restartTimer = null
            if (cancelled || connection.state !== HubConnectionState.Disconnected) return
            try {
              setConnectionState('connecting')
              if (!isLocalHub) negotiateRef.current = await negotiate(config.hubUrl, signalRUserId(config))
              if (cancelled) return
              await connection.start()
              console.log(`SignalR: Restarted (${why})`)
              setConnectionState('connected')
              restartDelay = RESTART_MIN_MS
              await catchUp('reconnect')
            } catch (e) {
              console.warn('SignalR: Restart failed, will retry', e)
              setConnectionState('disconnected')
              restartDelay = Math.min(restartDelay * 2, RESTART_MAX_MS)
              restartNow('retry')
            }
          }, why === 'retry' || why === 'closed' ? restartDelay : 0)
        }

        connection.onclose(() => {
          console.log('SignalR: Disconnected')
          setConnectionState('disconnected')
          restartNow('closed')
        })

        // Event handlers - BroadcastQuotes is the main one from QuoteManager
        connection.on('BroadcastQuotes', (data: any[]) => {
          const quotes: Quote[] = data.map(q => ({
            symbol: q.s || q.symbol || q.Symbol,
            bid: q.b || q.bid || q.Bid || 0,
            ask: q.a || q.ask || q.Ask || 0,
            last: q.l || q.last || q.Last || 0,
            volume: q.v || q.volume || q.Volume || 0,
            change: q.change || q.Change || 0,
            changePercent: q.changePercent || q.ChangePercent || 0,
            timestamp: new Date(),
          }))
          batchQuoteUpdate(quotes)
        })

        // BroadcastL1 - legacy format { symbol: { l, b, a, bz, az, t, ti }, ... }
        connection.on('BroadcastL1', (data: Record<string, any>) => {
          const quotes: Quote[] = Object.entries(data).map(([symbol, q]) => ({
            symbol,
            bid: q.b || 0,
            ask: q.a || 0,
            last: q.l || 0,
            volume: 0,
            change: 0,
            changePercent: 0,
            timestamp: new Date(),
          }))
          batchQuoteUpdate(quotes)
        })

        // Broadcast1sBar for 1-second bars
        connection.on('Broadcast1sBar', (data: any[]) => {
          const quotes: Quote[] = data.map(q => ({
            symbol: q.s || q.symbol,
            bid: 0,
            ask: 0,
            last: q.c || q.close || 0, // close price from bar
            volume: q.v || q.volume || 0,
            change: 0,
            changePercent: 0,
            timestamp: new Date(),
          }))
          batchQuoteUpdate(quotes)

          // Catalyst confirmation gate — feed raw bar (needs open/high/volume)
          for (const bar of data) {
            catalystConfirmer.onBar({
              s: bar.s || bar.symbol,
              t: bar.t || bar.time,
              o: bar.o ?? bar.open,
              h: bar.h ?? bar.high,
              l: bar.l ?? bar.low,
              c: bar.c ?? bar.close,
              v: bar.v ?? bar.volume,
            })
          }
        })

        // Alert clear handler
        connection.on('broadcastAlertClear', () => {
          console.log('broadcastAlertClear received')
          // Don't auto-clear, just log it
        })

        // Main alert handler - BroadcastAlertTrigger (used by legacy app)
        // AlertTrigger: { time, alert, alertName, watchlist, message, symbol, color }
        connection.on('BroadcastAlertTrigger', (data: any) => {
          // console.log('BroadcastAlertTrigger received:', data)

          // Parse JSON alert format: {"text": "...", "url": "..."}
          let message = ''
          let url: string | undefined
          const alertStr = data.alert || ''
          const alertName = data.alertName || 'Alert'

          if (alertStr.includes('"url":')) {
            try {
              const parsed = JSON.parse(alertStr.replace(/\n/g, ' ').replace(/\\/g, ' '))
              message = parsed.text || alertStr
              url = parsed.url
            } catch {
              message = alertStr
            }
          } else {
            message = data.message || alertStr
          }

          // Determine alert type from alertName
          let alertType: Alert['type'] = 'news'
          const lowerName = alertName.toLowerCase()
          if (lowerName.includes('filing') || lowerName.includes('pr')) {
            alertType = 'filing'
          } else if (lowerName.includes('catalyst')) {
            alertType = 'catalyst'
          } else if (lowerName.includes('trade')) {
            alertType = 'trade_exchange'
          }

          const alert: Alert = {
            id: crypto.randomUUID(),
            dedupKey: `legacy:${data.symbol}-${alertName}-${data.time}`,
            source: 'useSignalR:BroadcastAlertTrigger',
            symbol: data.symbol || '',
            message,
            type: alertType,
            color: data.color || '#4caf50',
            timestamp: parseEt(data.time) || new Date(),
            read: false,
            url,
          }
          addAlert(alert)
          handleAlertAudio(alertType, alert.message, configRef.current)
        })

        // Specific event handlers (alternative to BroadcastAlertTrigger)
        connection.on('newFiling', (data: any) => {
          // Filing SignalR broadcasts ALL filings — filter to watchlist symbols only
          const filingSymbolRaw = data.symbol || data.Symbol || data.s || ''
          const filingSymbols = filingSymbolRaw.split(',').map((s: string) => s.trim().toUpperCase()).filter(Boolean)
          const wlSymbols = new Set(
            watchlistsRef.current.flatMap(w => w.symbols.map(s => s.symbol.toUpperCase()))
          )
          const matchedSymbol = filingSymbols.find((s: string) => wlSymbols.has(s))
          if (!matchedSymbol) return  // not on watchlist — skip silently

          // ExcludeFilings: skip certain form types (pipe-separated, e.g. "SC 13G|4|D")
          const formType = data.form || data.form_type || data.category?.[0]?.term || ''
          const excludeStr = configRef.current.excludeFilings || ''
          if (excludeStr && formType) {
            const excludeList = excludeStr.split('|').map((s: string) => s.trim().toLowerCase())
            if (excludeList.includes(formType.toLowerCase())) return
          }

          console.log('newFiling: MATCH', matchedSymbol, formType)

          let message = ''
          let url: string | undefined = data.url || data.Url || undefined
          const alertStr = data.alert || data.message || ''

          if (alertStr.includes('"url":')) {
            try {
              const parsed = JSON.parse(alertStr.replace(/\n/g, ' ').replace(/\\/g, ' '))
              message = parsed.text || alertStr
              url = url || parsed.url
            } catch {
              message = alertStr
            }
          } else {
            message = data.title || data.Title || (formType ? `Filing form ${formType}` : alertStr) || 'New Filing'
          }

          const dcn = data.dcn || data.Dcn || ''
          const cik = data.cik || data.Cik || ''
          // Use the filing's recorded time (time_et / date / save_time) rather
          // than receive-time so chronological sort across sources is meaningful.
          const filingTimeRaw = data.time_et || data.date || data.save_time || data.Save_Time || null
          const filingTimestamp = filingTimeRaw ? parseEt(filingTimeRaw) : new Date()
          const alert: Alert = {
            id: crypto.randomUUID(),
            dedupKey: dcn ? `filing:${cik}-${dcn}` : `filing:${matchedSymbol}-${formType}-${Date.now()}`,
            source: 'useSignalR:newFiling',
            symbol: matchedSymbol,
            message,
            type: 'filing',
            color: alertTypeColorHex('filing'),
            timestamp: isNaN(filingTimestamp.getTime()) ? new Date() : filingTimestamp,
            read: false,
            url,
          }
          addAlert(alert)
          handleAlertAudio('filing', alert.message, configRef.current)
        })

        connection.on('newTradeExchange', (data: any) => {
          // Dedup with useTradeExchangePolling — SAME key format, message format, and
          // color so if both paths see the same post only one renders.
          const id = data.id || data.Id || Date.now()
          const src = data.source || data.Source || ''
          const content = data.content || data.message || data.Message || ''

          // Resolve post symbols: explicit .symbols[], fall back to primary .symbol,
          // then parse $cashtags + leading ticker from content. Mirror polling path.
          const explicit: string[] = Array.isArray(data.symbols) ? data.symbols
            : Array.isArray(data.Symbols) ? data.Symbols
            : []
          const primary = (data.symbol || data.Symbol || '').toString()
          let resolved: string[] = explicit.length > 0 ? explicit
            : primary ? [primary]
            : []
          if (resolved.length === 0) {
            const cashtags = content.match(/\$([A-Z]{1,5})/g)
            if (cashtags) resolved = Array.from(new Set(cashtags.map((m: string) => m.slice(1))))
            if (resolved.length === 0) {
              const leading = content.match(/^([A-Z]{1,5})\b[\s\-]/)
              if (leading) resolved = [leading[1]]
            }
          }

          // Respect the "Show All Trade Exchange" toggle, same as polling.
          const wlSymbols = new Set(
            watchlistsRef.current.flatMap(w => w.symbols.map(s => s.symbol.toUpperCase()))
          )
          const matched = resolved.find(s => wlSymbols.has(String(s).toUpperCase()))
          if (!matched && !configRef.current.showAllTradeExchange) return

          const alertSymbol = (matched || resolved[0] || '').toString().toUpperCase()
          const alert: Alert = {
            id: crypto.randomUUID(),
            dedupKey: `tx:${id}`,
            source: 'useSignalR:newTradeExchange',
            symbol: alertSymbol,
            message: src ? `[${src}] ${content}` : content,
            type: 'trade_exchange',
            color: alertTypeColorHex('trade_exchange'),
            timestamp: data.save_time_utc ? parseEt(data.save_time_utc) : new Date(),
            read: false,
          }
          addAlert(alert)
          handleAlertAudio('trade_exchange', alert.message, configRef.current)
        })

        connection.on('newCatalystScanner', (data: any) => {
          // Catalysts don't fire on receipt — they enter the confirmation queue
          // and only emit an Alert once price/volume moves confirm the story.
          // See lib/catalystConfirmer.ts.
          const symbol = (data.symbol || data.Symbol || data.s || '').toUpperCase()
          const title = data.title || data.Title || data.description || data.Description || data.msg || ''
          const price = Number(data.startPrice || data.StartPrice || 0)
          const saveTimeRaw = data.saveTime_et || data.SaveTime_et || ''
          const resId = data.resource_id || data.Resource_id || ''

          if (!symbol || !title || !saveTimeRaw) return
          const saveTime = parseEt(saveTimeRaw)
          if (isNaN(saveTime.getTime())) return

          catalystConfirmer.track({
            symbol,
            saveTime,
            startPrice: price,
            title,
            resourceId: resId || undefined,
            source: 'signalr',
          })
        })

        // Real-time PR/headline alerts from Azure Function CatalystScannerService
        connection.on('BroadcastNews', (data: any) => {
          // console.log('BroadcastNews received:', data)
          const symbol = data.symbol || data.Symbol || ''
          const headline = data.headline || data.title || data.Title || ''
          const storyId = data.story_id || data.storyId || data.resource_id || ''
          const url = storyId ? `/api/pr?id=${storyId}` : undefined
          const ts = data.savetime_et ? parseEt(data.savetime_et) : data.time_et ? parseEt(data.time_et) : new Date()

          // Ambulance-chaser / class-action PR blacklist
          const blacklistRegex = buildExcludePrRegex(configRef.current.excludePrPatterns)
          if (isBlacklistedPr(headline, blacklistRegex)) {
            console.log(`PR BLACKLIST skip [${symbol}]: ${(headline || '').slice(0, 80)}`)
            return
          }

          // Standard PR alert
          const alert: Alert = {
            id: crypto.randomUUID(),
            dedupKey: storyId ? `pr:${storyId}` : `pr:${symbol}-${(headline || '').slice(0, 40)}`,
            source: 'useSignalR:BroadcastNews',
            symbol,
            message: headline || `Press Release ${symbol}`,
            type: 'news',
            color: alertTypeColorHex('news'),
            timestamp: ts,
            read: false,
            url,
          }
          addAlert(alert)
          handleAlertAudio('news', alert.message, configRef.current)

          // FilteredPR: check keyword match and fire additional alert if matched
          const cfg = configRef.current
          if (headline && (cfg.filteredPrPositive || cfg.filteredPrNegative)) {
            const { matched, isPositive, isNegative } = isFilteredPrMatch(headline, cfg.filteredPrPositive, cfg.filteredPrNegative)
            if (matched) {
              const filteredAlert: Alert = {
                id: crypto.randomUUID(),
                dedupKey: `fpr:${storyId || symbol + '-' + (headline || '').slice(0, 40)}`,
                source: 'useSignalR:FilteredPR',
                symbol,
                message: `[${isPositive ? '+' : ''}${isNegative ? '-' : ''}] ${headline}`,
                type: 'news',
                color: isNegative ? '#ff4466' : '#00e676',
                timestamp: ts,
                read: false,
                url,
              }
              addAlert(filteredAlert)
              handleAlertAudio('news', filteredAlert.message, configRef.current)
              console.log(`FilteredPR: KEYWORD MATCH for ${symbol} (pos=${isPositive}, neg=${isNegative})`)
            }
          }
        })

        // 40%+ intraday gainer scanner: one line per symbol per day. Filtered against
        // the user's per-user banned list (Settings) client-side so the ban list is
        // instantly personal with no server round-trip.
        // Airtable reports — Grok / China / Dilution / IPO, mirrored server-side by
        // AirtableReportService and pushed here. The other three bases (Bagholder,
        // Why it is Moving, Press Release Summaries) are mirrored for the data ribbon
        // only and never broadcast, per Justin: "Ignore pushing any 40% Scan and
        // Catalyst PR new records to the timeline, but please push anything new in
        // Grok Reports, China Reports, Dilution Reports, and IPO Reports."
        //
        // These replace the browser-side polling for these bases: the server now owns
        // ingestion, which is what lets the same reports reach the data ribbon through
        // AlertsBySymbol.
        connection.on('newAirtableReport', (data: any) => {
          const symbol = (data.symbol || '').toUpperCase()
          if (!symbol) return

          // "SYMBOL: Title" is the shape Justin's bots already write and the shape he
          // asked the timeline to show, so the ticker is clickable and AHK fires.
          const message: string = data.message || `${symbol}: ${data.title || data.source || 'Report'}`

          const alert: Alert = {
            id: crypto.randomUUID(),
            // One row per Airtable record. His bots EDIT rows rather than adding them,
            // and an edit is a legitimately new alert — so the modified time is part of
            // the key, otherwise an updated report would be swallowed as a duplicate.
            dedupKey: `atr:${data.recordId || symbol}:${data.timestamp || ''}`,
            source: `useSignalR:newAirtableReport:${data.source || ''}`,
            symbol,
            message,
            // Typed 'rss' so it rides the existing ungated path — these are reports he
            // always wants, not watchlist-gated news.
            type: 'rss',
            color: data.color || alertTypeColorHex('rss'),
            timestamp: data.timestamp ? parseEt(data.timestamp) : new Date(),
            read: false,
            url: data.url || undefined,
          }
          addAlert(alert)
          handleAlertAudio('rss', alert.message, configRef.current)
        })

        connection.on('gainScanner', (data: any) => {
          const symbol = (data.symbol || '').toUpperCase()
          if (!symbol) return
          const banned = new Set(
            (configRef.current.bannedScannerSymbols || '')
              .split(/[|,\s]+/)
              .map((s: string) => s.trim().toUpperCase())
              .filter(Boolean)
          )
          if (banned.has(symbol)) return
          const pct = Number(data.pct || 0)
          const price = Number(data.price || 0)
          const alert: Alert = {
            id: crypto.randomUUID(),
            dedupKey: `gain:${symbol}:${etDateString()}`,  // one per symbol per day (matches server dedup + survives reconnect replay)
            source: 'useSignalR:gainScanner',
            symbol,
            message: `▲ ${pct.toFixed(0)}% intraday — $${price.toFixed(2)}`,
            type: 'scanner',
            color: alertTypeColorHex('scanner'),
            timestamp: data.timestamp ? parseEt(data.timestamp) : new Date(),
            read: false,
          }
          addAlert(alert)
          handleAlertAudio('scanner', alert.message, configRef.current)
        })

        // Another open copy of this login saved its watchlists / flags / price
        // alerts / settings. The server sends this to Clients.User(login), so it
        // reaches every window signed in as the same user and nobody else.
        // useCosmosSync pulls the new copy; a window ignores its own save.
        connection.on('userStateChanged', (data: any) => {
          notifyRemoteUserState({ revision: Number(data?.revision), origin: data?.origin })
        })

        // Timeline sync between the open copies of this login — see
        // lib/timelineSyncClient. The worker relays the body as a string.
        connection.on('timelineSync', (data: any) => {
          handleTimelineSyncMessage(data)
        })

        connection.on('tradingViewAlertRaw', (data: any) => {
          // console.log('tradingViewAlertRaw received:', data)

          // [TVDIAG] log every raw TV frame received off SignalR, before any
          // dedup — so we can confirm delivery even when it's later dropped.
          console.log('[TVDIAG] SignalR received tradingViewAlertRaw', { id: data.id || data.Id || '', received_utc: data.received_utc, seenIds: tvAlertIdsRef.current.size })

          // Dedup by alert ID (prevents replay on reconnect/backfill)
          const alertId = data.id || data.Id || ''
          if (alertId && tvAlertIdsRef.current.has(alertId)) {
            console.warn('[TVDIAG] DROPPED: SignalR dedup-set hit (already seen this id)', alertId)
            return
          }
          if (alertId) tvAlertIdsRef.current.add(alertId)

          const alert = buildTvAlert(data)
          addAlert(alert)
          handleAlertAudio('tradingview', alert.message, configRef.current)
        })

        // Scanner alerts - 4%+ movers (only goes to Scanner page, not AlertBar)
        connection.on('ScannerAlert', (data: any) => {
          // Add to scanner leaderboard only
          addScannerAlert({
            symbol: data.symbol || '',
            pctChange: data.pctChange || 0,
            price: data.price || 0,
            prevClose: data.prevClose || 0,
            session: data.session || 'MKT',
            bucket: data.bucket || null,
            timestamp: data.timestamp || new Date().toISOString(),
          })
        })

        // Start connection
        await connection.start()
        console.log('SignalR: Connected!')
        setConnectionState('connected')
        // Ask any copy of this login that is already running for its timeline
        // (Justin, 11/11). Any copy that answers is merged in; with nobody else
        // open this is a no-op and the backfills below do what they always did.
        timelineSyncConnected('connect')

        // Register catalyst confirmer callbacks once connected so it can
        // subscribe to 1s bars and emit confirmed alerts.
        catalystConfirmer.setCallbacks({
          subscribeSymbol: (symbol: string) => {
            const conn = connectionRef.current
            if (!conn || conn.state !== HubConnectionState.Connected) return
            conn.invoke('Sub1s', symbol).catch(err =>
              console.error('[catalyst-confirm] Sub1s failed for', symbol, err)
            )
          },
          onConfirmed: (cat, bar) => {
            const alert = buildConfirmedAlert(cat, bar)
            addAlert(alert)
            handleAlertAudio('catalyst', alert.message, configRef.current)

            // Mirror the CONFIRMED catalyst into Justin's "Catalyst PR's" Airtable
            // base so his automations can trigger off it. Reported from here, not
            // from the server, because the price/volume gate that keeps roughly one
            // headline in twenty runs in this file's confirmer — the server only ever
            // sees raw candidates, so writing there would be ~20x what he sees.
            //
            // Fire-and-forget, and never allowed to affect the alert: the timeline is
            // the job. The server dedupes on resource id, so the other open tabs all
            // reporting the same confirmation is expected and harmless.
            try {
              const base = configRef.current.hubUrl?.replace(/\/api\/?$/, '').replace(/\/$/, '')
              if (base) {
                void fetch(proxyUrl(`${base}/api/catalyst/confirmed`), {
                  method: 'POST',
                  headers: { 'Content-Type': 'application/json' },
                  body: JSON.stringify({
                    symbol: cat.symbol,
                    title: cat.title,
                    url: cat.resourceId ? `https://stage.news.scanzzers.com/tc/ampspr?id=${cat.resourceId}` : '',
                    resourceId: cat.resourceId || '',
                    notes: cat.startPrice ? `Confirmed at $${cat.startPrice.toFixed(2)}` : '',
                  }),
                }).catch(() => { /* never let the mirror break the alert */ })
              }
            } catch { /* same */ }
          },
        })

        // Send ping to confirm connection
        try {
          await connection.invoke('Ping')
          console.log('SignalR: Ping sent')
        } catch (e) {
          console.log('SignalR: Ping failed (ok if not supported)', e)
        }

        // Subscribe to alert triggers (only for local hub - Azure doesn't have this)
        if (isLocalHub) {
          try {
            await connection.invoke('SubAlertTriggers')
            console.log('SignalR: Subscribed to alert triggers')
          } catch (e) {
            console.log('SignalR: SubAlertTriggers failed', e)
          }
        }

        // Subscribe to quotes
        subscribeToQuotes()

        // TradingView backfill: rehydrate the timeline from server history.
        //
        // This used to fetch the right records and throw them away into the
        // dedup set, so any TV alert that fired before the app was open simply
        // did not exist in the timeline — Justin's "TV alerts from previous
        // close need to stay in the data ribbon", open since 16 June.
        //
        // Runs on first connect AND on every reconnect. That second call is the
        // one that matters in practice: Justin keeps TC open 24/7 and never
        // reboots, so the initial-connect path fires once and then never again.
        // Sleep/wake and wifi drops come back through onreconnected, which is
        // the only regular opportunity to catch up on what was missed while the
        // socket was down.
        //
        // Safe to call repeatedly — every record is checked against the dedup
        // set before it is built, and addAlerts dedups on dedupKey again.
        const runTvBackfill = async (reason: string) => {
          const cfg = configRef.current
          if (isLocalHub) return
          // One request per identity that can deliver to this client — the TC
          // login the live socket is bound to, any legacy TradingView id, and
          // the system webhook bucket. See lib/tvBackfillIdentities: asking
          // only for tradingViewId is why system alerts never came back and
          // why a user who never filled that box got no backfill at all.
          const identities = tvBackfillIdentities(cfg)
          if (identities.length === 0) return
          try {
            const trimmedUrl = cfg.hubUrl.replace(/\/api\/?$/, '').replace(/\/$/, '')
            console.log(`SignalR: TradingView backfill (${reason}) for`, identities.join(', '))

            // In parallel, and one failing identity must not cost the others —
            // the system bucket is the one every user depends on.
            const records = (
              await Promise.all(
                identities.map(async (id) => {
                  try {
                    const url = `${trimmedUrl}/api/tv/alerts?userid=${encodeURIComponent(id)}`
                    const resp = await fetch(proxyUrl(url))
                    if (!resp.ok) return []
                    const rows = await resp.json()
                    return Array.isArray(rows) ? rows : []
                  } catch {
                    return []
                  }
                }),
              )
            ).flat()
            console.log(`SignalR: TradingView backfill got ${records.length} alerts`)

            const since = new Date(prevMarketCloseISO()).getTime()
            const batch: Alert[] = []

            for (const record of records) {
              const id = record.id || record.Id || ''
              // Seed the dedup set regardless of age, so a reconnect replay of
              // an older alert still can't duplicate it.
              if (id) {
                if (tvAlertIdsRef.current.has(id)) continue
                tvAlertIdsRef.current.add(id)
              }
              const alert = buildTvAlert(record)
              const ts = alert.timestamp.getTime()
              if (!Number.isFinite(ts) || ts < since) continue
              batch.push(alert)
            }

            // One store write — addAlerts sorts and dedups on dedupKey, so a
            // record the live socket already delivered collapses instead of
            // showing twice.
            if (batch.length > 0) {
              addAlerts(batch)
              console.log(`SignalR: TradingView backfill (${reason}) added ${batch.length} alerts since previous close`)
            }
          } catch (e) {
            console.log('SignalR: TradingView backfill failed (non-critical)', e)
          }
        }

        tvBackfillRef.current = runTvBackfill
        await runTvBackfill('connect')

        // Stale quote re-subscription: check every 30s for symbols with no update in >3 min
        // Only during market hours (avoid spamming re-subs outside hours)
        staleQuoteTimer = setInterval(async () => {
          const conn = connectionRef.current
          if (!conn || conn.state !== HubConnectionState.Connected) return

          // Skip outside US market hours (4am-8pm ET roughly) to avoid re-sub spam
          const nowET = new Date(new Date().toLocaleString('en-US', { timeZone: 'America/New_York' }))
          const hour = nowET.getHours()
          const day = nowET.getDay()
          if (day === 0 || day === 6 || hour < 4 || hour >= 20) return

          const now = Date.now()
          const staleSymbols: string[] = []

          // Get all currently subscribed symbols
          const currentSymbols = subscribedSymbolsRef.current.split(',').filter(Boolean)
          for (const sym of currentSymbols) {
            const lastUpdate = quoteTimestampsRef.current.get(sym)
            if (!lastUpdate || (now - lastUpdate) > STALE_QUOTE_MS) {
              staleSymbols.push(sym)
            }
          }

          if (staleSymbols.length > 0) {
            console.log(`SignalR: Re-subscribing to ${staleSymbols.length} stale symbols`)
            await Promise.all(
              staleSymbols.map(sym =>
                conn.invoke('SubL1', sym).catch(err => {
                  const msg = String(err?.message || '')
                  if (msg.includes('Invocation canceled') || msg.includes('connection being closed')) return
                  console.error('SignalR: Re-sub failed for', sym, err)
                })
              )
            )
          }
        }, STALE_CHECK_INTERVAL_MS)

      } catch (err) {
        console.error('SignalR: Connection failed', err)
        setConnectionState('disconnected')
      }
    }

    connect()

    // Woke up, came back online, or came back into view: a dead socket
    // restarts now rather than at the next backoff step. A live one asks the
    // other open copies for their timeline (at most once a minute), so a copy
    // that missed a delete or Clear All while it was in the background, or
    // during a blip too short to drop the socket, lines up again.
    const onWake = (why: string) => {
      const conn = connectionRef.current
      if (!conn) return
      if (conn.state === HubConnectionState.Disconnected) { restartNow(why); return }
      if (conn.state === HubConnectionState.Connected && Date.now() - lastFocusHello > FOCUS_HELLO_MS) {
        lastFocusHello = Date.now()
        timelineSyncConnected(why)
      }
    }
    const onOnline = () => onWake('online')
    const onVisible = () => { if (document.visibilityState === 'visible') onWake('visible') }
    const onFocus = () => onWake('focus')
    window.addEventListener('online', onOnline)
    document.addEventListener('visibilitychange', onVisible)
    window.addEventListener('focus', onFocus)

    // Cleanup
    return () => {
      cancelled = true
      window.removeEventListener('online', onOnline)
      document.removeEventListener('visibilitychange', onVisible)
      window.removeEventListener('focus', onFocus)
      if (restartTimer) clearTimeout(restartTimer)
      // Drop the backfill closure — it captures this connection's config, and a
      // reconnect on a rebuilt connection must not fire the old one.
      tvBackfillRef.current = null
      if (tokenRefreshTimer) clearInterval(tokenRefreshTimer)
      if (staleQuoteTimer) clearInterval(staleQuoteTimer)
      if (quoteBatchTimerRef.current) clearTimeout(quoteBatchTimerRef.current)
      if (connectionRef.current) {
        connectionRef.current.stop()
      }
    }
  }, [config.hubUrl, config.tradingViewId])

  // Resubscribe when watchlists or flagged symbols actually change
  const symbolKey = [
    ...watchlists.flatMap(w => w.symbols.map(s => s.symbol)),
    ...Array.from(flaggedSymbols),
  ].sort().join(',')

  useEffect(() => {
    subscribeToQuotes()
  }, [symbolKey, subscribeToQuotes])

  return {
    connection: connectionRef.current,
    subscribeToQuotes,
  }
}
