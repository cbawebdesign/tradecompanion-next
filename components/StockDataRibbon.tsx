"use client"

import { useState, useEffect, useRef, useCallback, useReducer } from 'react'
import { useStore } from '@/store/useStore'
import { proxyUrl } from '@/lib/proxyUrl'
import { WatchlistChips } from './WatchlistChips'
import { ThemePills } from './ThemePills'
import { openInViewer } from '@/lib/linkViewer'

interface StockDataItem {
  Ticker: string
  CompanyName: string | null
  MarketCap: number | null
  SharesOutstanding: number | null
  SharesFloat: number | null
  InsiderOwnership: string | null
  InstOwnership: string | null
  ShortFloat: string | null
  AvgVolume: number | null
  Price: number | null
  LastUpdated: string | null
  Country: string | null
  Sector: string | null
  Theme: string | null
  Type: string | null
  Exchange: string | null
  Website: string | null
  NotesUrl: string | null
  Bookmarks: string | null
  Notes: string | null
  Notes2: string | null
  Notes3: string | null
}

const NUMBER_FIELDS = new Set(['SharesFloat', 'MarketCap', 'SharesOutstanding', 'AvgVolume'])
const NOTE_FIELDS = new Set(['Notes', 'Notes2', 'Notes3'])

// In-memory cache. Backed by localStorage with a 1-day TTL so the ribbon
// stays instant across page reloads. Stale-while-revalidate pattern: the
// cached entry shows immediately on click, then a background fetch updates
// it within ~1s — so notes edits and price changes propagate fast without
// the user ever seeing a spinner.
const STOCK_DATA_LS_KEY = 'tc-stockdata-cache-v1'
const STOCK_DATA_LS_TTL_MS = 24 * 60 * 60 * 1000  // 24h
const sharedCache: Record<string, StockDataItem> = {}

// The company name is rendered in the pane header ABOVE this component (Justin,
// 9/23: "can you move the company name to the row above?"), but it only exists
// inside the StockData payload this component fetches. The cache is a plain
// object with no change notification, so a header reading it directly would show
// the ticker alone and never update when the name landed a moment later.
//
// Hence a minimal subscription: writers call notifyStockCache(), useCompanyName
// re-renders its host. Cheaper than lifting the whole fetch into every caller,
// and the three panes that show a ribbon all get it for free.
const cacheListeners = new Set<() => void>()
function notifyStockCache() { cacheListeners.forEach((f) => { try { f() } catch { /* ignore */ } }) }

export function getCachedCompanyName(symbol: string | null | undefined): string | null {
  if (!symbol) return null
  return sharedCache[symbol.toUpperCase()]?.CompanyName || null
}

/** Company name for a symbol, re-rendering once the fetch populates the cache. */
export function useCompanyName(symbol: string | null | undefined): string | null {
  const [, bump] = useReducer((x: number) => x + 1, 0)
  useEffect(() => {
    cacheListeners.add(bump)
    return () => { cacheListeners.delete(bump) }
  }, [])
  return getCachedCompanyName(symbol)
}

/**
 * Airtable report links for a symbol, shared between the ribbon's button row
 * and the pane header that shows the China score.
 *
 * Same shape of problem useCompanyName solves: the score has to render in the
 * header ABOVE this component (Justin: "display it on the far right in the data
 * ribbon", with the mock showing it on the ticker/company-name line), but the
 * data arrives from the ribbon's own fetch. Rather than have three panes each
 * fetch the same endpoint, the response is cached here and both readers
 * subscribe.
 *
 * Cache then revalidate: a cached entry renders immediately when you click back
 * to a symbol, and the refetch corrects it a moment later. Not persisted to
 * localStorage — reports change far more often than company names, and the call
 * is cheap.
 */
export type ReportLink = {
  label: string
  source: string
  present: boolean
  url: string
  title: string
  score?: number | null
}
type ReportLinksEntry = { links: ReportLink[]; chinaScore: number | null }

const reportLinksCache: Record<string, ReportLinksEntry> = {}
const reportLinkListeners = new Set<() => void>()
const reportLinksInflight = new Set<string>()

function notifyReportLinks() {
  reportLinkListeners.forEach((f) => { try { f() } catch { /* ignore */ } })
}

function loadReportLinks(symbol: string, baseApi: string) {
  const upper = symbol.toUpperCase()
  // Two subscribers mount together for the same symbol; only one should fetch.
  if (reportLinksInflight.has(upper)) return
  reportLinksInflight.add(upper)

  fetch(proxyUrl(`${baseApi}/reports/links?symbol=${encodeURIComponent(upper)}`))
    .then((r) => (r.ok ? r.json() : null))
    .then((j) => {
      if (!Array.isArray(j?.links)) return
      reportLinksCache[upper] = {
        links: j.links as ReportLink[],
        // Explicitly null, never 0, when there is no China record — the base
        // holds genuine 0.0 scores and they must stay distinguishable.
        chinaScore: typeof j.chinaScore === 'number' ? j.chinaScore : null,
      }
      notifyReportLinks()
    })
    .catch(() => { /* no report row for this symbol */ })
    .finally(() => { reportLinksInflight.delete(upper) })
}

function useReportLinksEntry(symbol: string | null | undefined): ReportLinksEntry | null {
  const hubUrl = useStore((s) => s.config.hubUrl)
  const [, bump] = useReducer((x: number) => x + 1, 0)

  useEffect(() => {
    reportLinkListeners.add(bump)
    return () => { reportLinkListeners.delete(bump) }
  }, [])

  useEffect(() => {
    if (!symbol) return
    const baseApi = hubUrl.replace(/\/api\/?$/, '').replace(/\/$/, '') + '/api'
    loadReportLinks(symbol, baseApi)
  }, [symbol, hubUrl])

  return symbol ? reportLinksCache[symbol.toUpperCase()] ?? null : null
}

/**
 * The China Reports "Score" for a symbol, or null when that base holds no
 * record for it — Justin: "If there is not a record in the China Reports
 * airtable DB then do nothing."
 */
export function useChinaScore(symbol: string | null | undefined): number | null {
  return useReportLinksEntry(symbol)?.chinaScore ?? null
}

/**
 * Always one decimal: `8.5/10`, and `2.0/10` rather than `2/10`.
 *
 * Justin (10/21): "can you format the score in the top right of the data ribbon
 * to always have a decimal for the score (X.X/10)". Fixed width also stops the
 * badge jittering as you arrow between symbols.
 */
export function formatChinaScore(score: number): string {
  return `${score.toFixed(1)}/10`
}

/**
 * China score for a pane header, pushed to the far right.
 *
 * Renders nothing at all when the symbol has no China Report record, per
 * Justin: "If there is not a record in the China Reports airtable DB then do
 * nothing." Note that is NOT the same as a score of zero — the base contains
 * real 0.0 scores, and those do render.
 *
 * Coloured to match the ticker beside it ("maybe match up the color to a gray
 * similar to the color of the symbol in the same row").
 */
export function ChinaScoreBadge({ symbol }: { symbol: string | null | undefined }) {
  const score = useChinaScore(symbol)
  if (score == null) return null
  return (
    <span
      className="ml-auto flex-shrink-0 text-sm font-semibold tabular-nums"
      style={{ color: 'var(--text-secondary)' }}
      title={`China report score — click the China button for the reasoning behind ${formatChinaScore(score)}`}
    >
      {formatChinaScore(score)}
    </span>
  )
}

interface PersistedCacheEntry { data: StockDataItem; ts: number }

// Hydrate cache from localStorage on first import. Drops entries older than TTL.
if (typeof window !== 'undefined') {
  try {
    const raw = localStorage.getItem(STOCK_DATA_LS_KEY)
    if (raw) {
      const parsed = JSON.parse(raw) as Record<string, PersistedCacheEntry>
      const now = Date.now()
      for (const [sym, entry] of Object.entries(parsed)) {
        if (entry?.data && entry?.ts && now - entry.ts < STOCK_DATA_LS_TTL_MS) {
          sharedCache[sym] = entry.data
          notifyStockCache()
        }
      }
    }
  } catch { /* ignore corrupt storage */ }
}

// Throttled write to localStorage so we don't burn cycles on every cache hit.
let _lsWriteTimer: ReturnType<typeof setTimeout> | null = null
function persistCache() {
  if (typeof window === 'undefined') return
  if (_lsWriteTimer) return  // already scheduled
  _lsWriteTimer = setTimeout(() => {
    _lsWriteTimer = null
    try {
      const out: Record<string, PersistedCacheEntry> = {}
      const now = Date.now()
      for (const [sym, data] of Object.entries(sharedCache)) {
        out[sym] = { data, ts: now }
      }
      localStorage.setItem(STOCK_DATA_LS_KEY, JSON.stringify(out))
    } catch { /* quota / private mode — give up silently */ }
  }, 1000)
}

// Returns the app-login username that should be used to read/write per-user notes.
// Must match what legacy desktop sends (legacy reads sessionStorage.tc_user.username).
// Web's LoginGate stores the same login session under sessionStorage.tc_session, so
// we prefer tc_session, fall back to tc_user for cross-compat, then null.
function getNoteUsername(): string | null {
  try {
    const sess = sessionStorage.getItem('tc_session')
    if (sess) {
      const parsed = JSON.parse(sess)
      if (parsed?.username) return parsed.username
    }
    const legacy = sessionStorage.getItem('tc_user')
    if (legacy) {
      const parsed = JSON.parse(legacy)
      if (parsed?.username) return parsed.username
    }
  } catch { /* fall through */ }
  return null
}

/**
 * Market cap in millions (the StockData MarketCap field), from the shared cache
 * or one fetch. null when TC holds no figure for the symbol. Used by the
 * catalyst confirmer to pick its move threshold.
 */
export async function getMarketCapM(symbol: string, hubUrl: string): Promise<number | null> {
  const upper = symbol.toUpperCase()
  const fromCache = (sharedCache[upper] as any)?.MarketCap
  if (typeof fromCache === 'number' && fromCache > 0) return fromCache
  if (!hubUrl) return null
  const baseApi = hubUrl.replace(/\/api\/?$/, '').replace(/\/$/, '') + '/api'
  try {
    const r = await fetch(proxyUrl(`${baseApi}/StockData?symbol=${encodeURIComponent(upper)}`))
    if (!r.ok) return null
    const item = normalizeStockData(await r.json())
    sharedCache[upper] = item
    persistCache()
    notifyStockCache()
    const cap = (item as any)?.MarketCap
    return typeof cap === 'number' && cap > 0 ? cap : null
  } catch {
    return null
  }
}

/** Background-preload StockData for a list of symbols into the shared cache */
let _preloading = false
export function preloadStockData(symbols: string[], hubUrl: string) {
  if (_preloading) return
  _preloading = true
  const baseApi = hubUrl.replace(/\/api\/?$/, '').replace(/\/$/, '') + '/api'
  const uncached = symbols.filter(s => !sharedCache[s.toUpperCase()])
  if (uncached.length === 0) { _preloading = false; return }
  console.log(`StockDataRibbon: preloading ${uncached.length} symbols`)

  // One request per 200 symbols instead of one per symbol.
  //
  // This used to fire a GET per ticker, ten at a time. On Justin's account
  // that was 42 round trips on every load and his console filled with red,
  // because the single-symbol route answers 404 for a ticker we hold no
  // record for — an ordinary outcome, reported as a failure 30-odd times a
  // load. The batch route just omits those.
  //
  // The request count matters more than the noise: this is a 1-CPU worker,
  // and 42 concurrent-ish requests on startup is the same kind of load that
  // starved its thread pool and left the ribbon hanging for 11 seconds in
  // September.
  const CHUNK = 200   // server caps at 500
  const chunks: string[][] = []
  for (let i = 0; i < uncached.length; i += CHUNK) chunks.push(uncached.slice(i, i + CHUNK))

  Promise.all(
    chunks.map(c =>
      fetch(proxyUrl(`${baseApi}/StockData/batch?symbols=${encodeURIComponent(c.map(x => x.toUpperCase()).join(','))}`))
        .then(r => (r.ok ? r.json() : null))
        .catch(() => null),
    ),
  ).then(responses => {
    let n = 0
    for (const j of responses) {
      for (const item of (j?.items ?? [])) {
        const ticker = String(item?.Ticker || '').toUpperCase()
        if (!ticker) continue
        sharedCache[ticker] = normalizeStockData(item)
        n++
      }
    }
    // Persist and notify ONCE for the whole preload rather than per symbol —
    // the old loop re-rendered every subscriber up to 42 times on startup.
    if (n > 0) { persistCache(); notifyStockCache() }
    console.log(`StockDataRibbon: preloaded ${n}/${uncached.length} symbols in ${chunks.length} request(s)`)
  }).finally(() => { _preloading = false })
}

function formatMillions(val: number | null | undefined): string {
  if (val == null || val === 0) return '\u2014'
  if (val >= 1000) return (val / 1000).toFixed(1) + 'B'
  if (val >= 1) return val.toFixed(1) + 'M'
  return (val * 1000).toFixed(0) + 'K'
}

/** Normalize API response — some fields (Notes, etc.) may come back as per-user objects like {cbaweb: "text"} */
function normalizeStockData(raw: any, user?: string | null): any {
  if (!raw || typeof raw !== 'object') return raw
  const result = { ...raw }
  for (const key of Object.keys(result)) {
    const val = result[key]
    if (val && typeof val === 'object' && !Array.isArray(val) && key !== 'Ticker') {
      // Per-user object — extract this user's value, falling back to first value
      // present (matches legacy behavior so visitors without a login still see notes).
      if (user && val[user] !== undefined) {
        result[key] = val[user]
      } else {
        const values = Object.values(val)
        result[key] = values.length > 0 ? values[0] : null
      }
    }
  }
  return result
}

function emptyData(ticker: string): StockDataItem {
  return {
    Ticker: ticker.toUpperCase(),
    CompanyName: null,
    MarketCap: null, SharesOutstanding: null, SharesFloat: null,
    InsiderOwnership: null, InstOwnership: null, ShortFloat: null,
    AvgVolume: null, Price: null, LastUpdated: null,
    Country: null, Sector: null, Theme: null, Type: null, Exchange: null,
    Website: null, NotesUrl: null, Bookmarks: null, Notes: null, Notes2: null, Notes3: null,
  }
}

export function StockDataRibbon({ symbol }: { symbol: string | null }) {
  const hubUrl = useStore((s) => s.config.hubUrl)
  // Notes are bucketed server-side by whatever identifier we pass as `user`.
  // Legacy uses the app-login username (e.g. "cbaweb") from sessionStorage.tc_user.
  // Web was passing config.userKey (TC-XXXXXX) here — that creates a separate
  // notes bucket, breaking sync. Use the same login username legacy uses so the
  // two apps see the same per-symbol notes.
  const noteUser = (typeof window !== 'undefined' ? getNoteUsername() : null)
  const [data, setData] = useState<StockDataItem | null>(null)
  const [loading, setLoading] = useState(false)
  const [editingField, setEditingField] = useState<string | null>(null)
  const [fieldDraft, setFieldDraft] = useState('')
  const [saving, setSaving] = useState(false)
  const [saveStatus, setSaveStatus] = useState<string | null>(null)
  const abortRef = useRef<AbortController | null>(null)
  const saveStatusTimer = useRef<ReturnType<typeof setTimeout> | null>(null)
  // Latest selected symbol, updated every render — lets an in-flight fetch's
  // .then bail if the selection already moved on (covers the narrow window
  // where a response resolves just before its AbortController fires).
  const symbolRef = useRef(symbol)
  symbolRef.current = symbol

  const baseApi = hubUrl.replace(/\/api\/?$/, '').replace(/\/$/, '') + '/api'

  // --- Float refresh (AskEdgar) ---
  const [floatBusy, setFloatBusy] = useState(false)
  const [floatMsg, setFloatMsg] = useState<{ text: string; tone: 'ok' | 'warn' | 'err' } | null>(null)

  const refreshFloat = useCallback(async (force: boolean) => {
    const t = symbolRef.current
    if (!t || floatBusy) return
    setFloatBusy(true)
    setFloatMsg(null)
    try {
      const url = `${baseApi}/RefreshFloat?symbol=${encodeURIComponent(t.toUpperCase())}${force ? '&force=true' : ''}`
      const resp = await fetch(proxyUrl(url), { method: 'POST' })
      const json = await resp.json().catch(() => null)
      if (!resp.ok || !json?.ok) {
        setFloatMsg({ text: json?.reason || `Failed (${resp.status})`, tone: 'err' })
        return
      }
      // Justin (10/21): "remove all of these messages. Just assume that the
      // update worked. If we do get an error, ONLY report an error." A skip is
      // the guard working as intended, so it says nothing.
      if (json.skipped) return
      // AskEdgar's audited coverage stops around $1B market cap, so a large cap
      // legitimately returns nothing. Not an error, and now not a message.
      if (json.floatM == null && json.sharesOutM == null) return
      // Fold the new figures into the row and the shared cache so the ribbon
      // updates without a refetch, and other panes see it too.
      const upper = t.toUpperCase()
      setData((prev) => {
        if (!prev) return prev
        const next = {
          ...prev,
          SharesFloat: json.floatM ?? prev.SharesFloat,
          SharesOutstanding: json.sharesOutM ?? prev.SharesOutstanding,
          MarketCap: json.marketCapM ?? prev.MarketCap,
        }
        sharedCache[upper] = next
        notifyStockCache()
        return next
      })
    } catch (err: any) {
      setFloatMsg({ text: err?.message || 'Failed', tone: 'err' })
    } finally {
      setFloatBusy(false)
      window.setTimeout(() => setFloatMsg(null), 4000)
    }
  }, [baseApi, floatBusy])

  // --- Report link buttons (Data Ribbon 2.0) ---
  //
  // Justin: a static row above the watchlists with Dilution / Resistance / China
  // / Catalysts. "If a symbol has a record in each DB, then activate the URL from
  // the airtable DB when a TC user clicks the button… if there is no symbol in
  // the db display it white show there is no record."
  //
  // The server returns every base in a fixed order with present=true/false;
  // only the present ones are drawn (Justin, 11/30), so the order holds.
  // Shared with the pane header, which renders the China score off the same
  // response — see useReportLinksEntry above. Keyed by symbol, so there is no
  // stale-response race to guard against here any more.
  const reportLinks = useReportLinksEntry(symbol)?.links ?? null
  const presentReports = (reportLinks ?? []).filter((l) => l.present && l.url)

  useEffect(() => {
    if (!symbol) { setData(null); return }
    const upper = symbol.toUpperCase()

    if (sharedCache[upper]) setData(sharedCache[upper])
    // No cache yet: clear the previous symbol's data so the ribbon shows the
    // Loading state instead of the WRONG symbol's (still-editable) data while
    // this fetch is in flight. Editing that stale data saved to the wrong
    // ticker — "while I'm updating it switches and I was updating the wrong symbol".
    else { setData(null); setLoading(true) }

    abortRef.current?.abort()
    const controller = new AbortController()
    abortRef.current = controller

    const userParam = noteUser ? `&user=${encodeURIComponent(noteUser)}` : ''
    fetch(proxyUrl(`${baseApi}/StockData?symbol=${encodeURIComponent(upper)}${userParam}`), { signal: controller.signal })
      .then(r => {
        if (!r.ok) { if (r.status === 404) return null; throw new Error(`HTTP ${r.status}`) }
        return r.json()
      })
      .then(json => {
        // Selection changed while this response was in flight: abort() was called
        // on our controller, but a response that resolved just before the abort
        // would still run this .then and clobber the newly-selected symbol.
        if (controller.signal.aborted || symbolRef.current?.toUpperCase() !== upper) return
        const item = json ? normalizeStockData(json, noteUser) : emptyData(upper)
        if (json) { sharedCache[upper] = item; persistCache(); notifyStockCache() }
        setData(item)
        setLoading(false)
      })
      .catch(err => {
        if (err.name !== 'AbortError') {
          setData(sharedCache[upper] || emptyData(upper))
          setLoading(false)
        }
      })

    setEditingField(null)
    setSaveStatus(null)
    return () => controller.abort()
  }, [symbol, baseApi, noteUser])

  const startEdit = useCallback((field: string, currentValue: string | number | null) => {
    setEditingField(field)
    setFieldDraft(currentValue != null ? String(currentValue) : '')
  }, [])

  const cancelEdit = useCallback(() => setEditingField(null), [])

  const saveField = useCallback(() => {
    if (!data || !editingField) return
    // Hard stop against an edit landing on a stale record: if a slow load swapped
    // `data` to a different symbol than the one currently selected, never save.
    if (!symbol || data.Ticker.toUpperCase() !== symbol.toUpperCase()) return

    const value = NUMBER_FIELDS.has(editingField)
      ? (fieldDraft.trim() === '' ? null : parseFloat(fieldDraft))
      : (fieldDraft.trim() === '' ? null : fieldDraft.trim())

    const field = editingField
    const prev = data
    const updated = { ...data, [field]: value } as StockDataItem

    // Optimistic: apply locally + close editor immediately so UI feels instant
    sharedCache[data.Ticker.toUpperCase()] = updated
    notifyStockCache()
    persistCache()
    setData(updated)
    setEditingField(null)
    setSaving(false)
    setSaveStatus('Saved')
    if (saveStatusTimer.current) clearTimeout(saveStatusTimer.current)
    saveStatusTimer.current = setTimeout(() => setSaveStatus(null), 1500)

    const saveBody: Record<string, any> = { [field]: value }
    if (NOTE_FIELDS.has(field) && noteUser) {
      saveBody._user = noteUser
    }

    // Fire PUT in background; on failure, revert and surface error
    fetch(proxyUrl(`${baseApi}/tcadmin/stockdata/${encodeURIComponent(data.Ticker)}`), {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(saveBody),
    })
      .then(r => { if (!r.ok) throw new Error(`HTTP ${r.status}`) })
      .catch(() => {
        sharedCache[prev.Ticker.toUpperCase()] = prev
        persistCache()
        setData(prev)
        setSaveStatus('Error saving')
        if (saveStatusTimer.current) clearTimeout(saveStatusTimer.current)
        saveStatusTimer.current = setTimeout(() => setSaveStatus(null), 3000)
      })
  }, [data, editingField, fieldDraft, baseApi, noteUser, symbol])

  // --- Plain render helpers (NOT components — called as functions to avoid remount) ---

  function renderSep() {
    return <span style={{ color: 'var(--border-glass)' }}>|</span>
  }

  function renderField(label: string, field: string, display: string, raw: string | number | null, valueStyle?: React.CSSProperties) {
    const isEditing = editingField === field
    return (
      <span className="inline-flex gap-0.5 items-center">
        <span style={{ color: 'var(--text-muted)' }}>{label}</span>
        {isEditing ? (
          <input
            type="text"
            value={fieldDraft}
            onChange={(e) => setFieldDraft(e.target.value)}
            onKeyDown={(e) => { if (e.key === 'Enter') saveField(); if (e.key === 'Escape') cancelEdit() }}
            onBlur={() => { if (!saving) saveField() }}
            autoFocus
            disabled={saving}
            className="bg-black/50 border border-gray-600 rounded-sm text-xs px-1 outline-none"
            style={{ color: '#eee', width: '70px' }}
          />
        ) : (
          <span
            className="font-medium cursor-pointer hover:underline"
            style={valueStyle || { color: '#00e676' }}
            onDoubleClick={() => startEdit(field, raw)}
            title="Double-click to edit"
          >
            {display}
          </span>
        )}
      </span>
    )
  }

  function renderNotesRow(label: string, field: string, value: string | null, isLast: boolean) {
    const isEditing = editingField === field
    return (
      <div
        className="flex items-center gap-1.5 px-1.5 py-1"
        style={{
          background: 'var(--bg-glass)',
          borderTop: '1px solid rgba(255,255,255,0.06)',
          borderRadius: isLast ? '0 0 3px 3px' : '0',
          marginBottom: isLast ? '4px' : '0',
        }}
      >
        <span className="text-[10px] font-semibold uppercase tracking-wider min-w-[65px]" style={{ color: 'var(--text-muted)' }}>
          {label}
        </span>
        {isEditing ? (
          <>
            <input
              type="text"
              value={fieldDraft}
              onChange={(e) => setFieldDraft(e.target.value)}
              onKeyDown={(e) => { if (e.key === 'Enter') saveField(); if (e.key === 'Escape') cancelEdit() }}
              onBlur={() => { if (!saving) saveField() }}
              autoFocus
              disabled={saving}
              placeholder={`${label}... (Enter to save, Esc to cancel)`}
              className="flex-1 bg-black/50 border border-gray-600 rounded-sm text-xs px-1.5 py-0.5 outline-none"
              style={{ color: '#eee' }}
            />
            {saving && <span className="text-[10px] italic" style={{ color: 'var(--text-muted)' }}>Saving...</span>}
          </>
        ) : (
          <span
            className={`flex-1 text-xs cursor-pointer min-h-[18px] ${value ? '' : 'italic'}`}
            style={{ color: value ? '#ccc' : '#555', wordBreak: 'break-word' }}
            onDoubleClick={() => startEdit(field, value)}
            title="Double-click to edit"
          >
            {value || '\u00A0'}
          </span>
        )}
      </div>
    )
  }

  // --- Render ---

  if (!symbol) return null
  if (loading && !data) {
    return (
      <div className="flex items-center gap-1 px-1.5 py-1 text-xs rounded-t" style={{ background: 'var(--bg-glass)' }}>
        <span style={{ color: 'var(--text-muted)', fontStyle: 'italic' }}>Loading...</span>
      </div>
    )
  }
  if (!data) return null

  return (
    <div>
      {/* Data ribbon.

          Two children, not one wrapping row: the fields wrap freely on the left,
          and the float button is pinned to the right of the whole block.

          The first attempt put the button inside the wrapping row with ml-auto,
          which right-aligns it on whatever line it happens to land on. The ribbon
          wraps to three lines, so it ended up at the end of the LAST line rather
          than on the right — Justin: "the float refresh button isn't on the
          right". ml-auto cannot pin across a wrap; an outer flex can. */}
      <div
        className="flex items-start gap-1 px-1.5 py-1 text-xs rounded-t"
        style={{ background: 'var(--bg-glass)' }}
      >
      <div className="flex items-center gap-1 flex-wrap flex-1 min-w-0">
        {/* Ribbon header \u2014 Justin (9/12): the header needs the company name,
            which had no backend field to hold it until now. Falls back to the
            ticker alone while a newly-listed symbol is still being filled in,
            so nothing shifts once the name arrives. */}
        {/* Justin ("Data Ribbon Touchup", 10/27): MVPHS and FVOL removed — both
            were placeholders that never had data. Country and Exchange are off
            the ribbon too, but only the rendering: both stay in StockDataItem and
            in the database ("keep all the information we have on these"), so
            re-adding them is one renderField line each. China is covered by the
            China button. */}
        {renderField('Float', 'SharesFloat', formatMillions(data.SharesFloat), data.SharesFloat)}
        {renderSep()}
        {renderField('O/S', 'SharesOutstanding', formatMillions(data.SharesOutstanding), data.SharesOutstanding)}
        {renderSep()}
        <span className="inline-flex gap-0.5 items-center">
          <span style={{ color: 'var(--text-muted)' }}>MCap</span>
          <span className="font-medium" style={{ color: '#00e676' }}>{formatMillions(data.MarketCap)}</span>
        </span>
        {renderSep()}
        {/* Meeting 10/31: the manual Sector / Theme fields are replaced by pills
            from Justin's Theme Tracker in Airtable. Sector and Theme stay in
            StockDataItem and the database; only the rendering is gone. */}
        <ThemePills symbol={data.Ticker || symbol} />
        {/* Justin (5/21): hide Type from the TC ribbon, keep it editable in
            the Admin Dashboard. The field stays in StockDataItem + on the
            server \u2014 we just don't render it here. */}
        {/* The legacy link row that used to sit here \u2014 Dilution, Finviz, X,
            Options, Dividends, Filings, Website, Notes URL, Bookmarks \u2014 is gone
            as of the Data Ribbon Step 2 note: "I'm ready to remove the legacy
            buttons on the data ribbon."

            Website / Notes URL / Bookmarks are still stored on the symbol and
            still editable from the Admin Dashboard; only the ribbon rendering
            was removed, so nothing is lost if he wants any of them back. */}
        {saveStatus && (
          <>
            {renderSep()}
            <span className="text-[10px]" style={{ color: saveStatus === 'Saved' ? '#00e676' : '#f85149' }}>{saveStatus}</span>
          </>
        )}

      </div>

        {/* Float refresh. Outside the wrapping div so it stays pinned right no
            matter how many lines the fields take. One button here rather than
            three copies across Watchlist / Alerts / Themes.

            The 30-day guard lives server-side and applies only to this button —
            scanner hits refresh unconditionally. AskEdgar bills per lookup and a
            float changes a few times a year, so leaning on the button should not
            cost credits. */}
        <span className="inline-flex items-center gap-1 pl-2 flex-shrink-0">
          {floatMsg && (
            <span className="text-[10px]" style={{ color: floatMsg.tone === 'ok' ? '#00e676' : floatMsg.tone === 'warn' ? '#eab308' : '#f85149' }}>
              {floatMsg.text}
            </span>
          )}
          <button
            onClick={(e) => { e.stopPropagation(); void refreshFloat(false) }}
            onContextMenu={(e) => { e.preventDefault(); e.stopPropagation(); void refreshFloat(true) }}
            disabled={floatBusy}
            className="px-1.5 py-0.5 rounded text-[10px] font-medium transition-opacity disabled:opacity-50"
            style={{ background: 'var(--bg-glass)', border: '1px solid var(--border-glass)', color: 'var(--text-secondary)' }}
            /* Justin asked for exactly this wording and nothing else. The
               right-click force still works, just undocumented here. */
            title="Refresh float and shares outstanding"
          >
            {floatBusy ? '…' : '⟳ Float'}
          </button>
        </span>
      </div>

      {/* Report links — the row directly above the watchlists (Data Ribbon
          2.0). Justin (11/30): show ONLY the reports this symbol has, in blue,
          in the server's order (Dilution, Resistance, China, Catalysts,
          Overview, Earnings). "on a symbol like NVDA where 'Dilution' doesn't
          matter the UI will be clean and not even display it." This replaces
          the earlier white "no record" placeholders. A symbol with no reports
          (or one still loading) shows no row at all. */}
      {presentReports.length > 0 && (
        <div className="flex items-center gap-2 px-1.5 py-1 text-xs flex-wrap"
             style={{ background: 'var(--bg-glass)' }}>
          {presentReports.map((l) => (
            <button
              key={l.label}
              onClick={(e) => {
                e.stopPropagation()
                // allowOpenInTab: false — these research pages stay inside TC.
                openInViewer(l.url, `${data.Ticker} — ${l.label}`, { allowOpenInTab: false })
              }}
              className="px-1 font-medium"
              style={{
                // #64b5f6 — the same blue the old Finviz / X / Dividends /
                // Filings links used (Justin asked for it over the darker,
                // theme-dependent accent).
                color: '#64b5f6',
                cursor: 'pointer',
                background: 'transparent',
                border: 0,
              }}
              title={l.title || `Open ${l.label} report`}
            >
              {l.label}
            </button>
          ))}
        </div>
      )}

      {/* Watchlist row — quick add/remove from inside the ribbon */}
      <WatchlistChips symbol={data.Ticker} />

      {/* Notes rows */}
      {renderNotesRow('General', 'Notes', data.Notes, false)}
      {renderNotesRow('Dilution', 'Notes2', data.Notes2, false)}
      {renderNotesRow('Trade Plan', 'Notes3', data.Notes3, true)}
    </div>
  )
}
