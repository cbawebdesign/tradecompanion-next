import { ET_ZONE, etDateString, parseEt } from '@/lib/etTime'
/**
 * The Library tab — Justin's spec ("Trade Companion — Library tab", 11/19):
 * curated YouTube videos and Substack articles from his YouTube TC and
 * Substack TC Airtable bases, served merged by the worker at /api/Library.
 *
 * Everything here is pure so the rules can be tested without a browser.
 *
 * Per-user state (saved, cleared, toolbar tags) lives in config.library, so it
 * rides the webConfig blob like starredThemes: saved to the login's server
 * document and pushed live to every open session and pop-out.
 */

export type LibraryKind = 'video' | 'article'
export type KindFilter = 'all' | LibraryKind

export interface LibraryItem {
  id: string              // "v:recXXX" | "a:recXXX"
  kind: LibraryKind
  name: string            // creator
  date: string | null     // ISO (the Date field)
  added: string           // ISO (when the record was created in Airtable)
  title: string
  link: string | null
  youtubeId: string | null
  tags: string[]
  thumbnail: string | null
  avatar: string | null
  summary: string | null
  tickers: string[]
}

export interface TagCount { tag: string; count: number }

export interface LibraryData {
  asOfUtc: string
  items: LibraryItem[]
  tags: TagCount[]
}

/**
 * The worker's list as sent. Since 11/23 it carries no image links (they
 * expire, and at ~36k records they were most of the download): `hasThumb`
 * says a record has a Thumbnail, and `avatars` maps each creator to a record
 * holding their avatar; both are fetched from /api/LibraryImage. An older
 * worker sent `thumbnail` / `avatar` links directly; both shapes are read.
 */
export type WireItem = Partial<LibraryItem> & Pick<LibraryItem, 'id' | 'kind' | 'title'> & { hasThumb?: boolean }

export function normalizeItems(wire: WireItem[], avatars: Record<string, string> | undefined, apiBase: string): LibraryItem[] {
  const img = (id: string, f: 'thumb' | 'avatar') => `${apiBase}/LibraryImage?id=${encodeURIComponent(id)}&f=${f}`
  const avatarByCreator = new Map<string, string>()
  return wire.map(w => {
    const name = w.name ?? ''
    let avatar = w.avatar ?? null
    if (avatar == null && avatars) {
      const key = sourceKey(w.kind, name)
      const rec = avatars[key]
      if (rec) {
        avatar = avatarByCreator.get(key) ?? img(rec, 'avatar')
        avatarByCreator.set(key, avatar)
      }
    }
    const youtubeId = w.youtubeId ?? null
    const thumbnail = w.thumbnail
      ?? (w.hasThumb ? img(w.id, 'thumb') : w.kind === 'video' && youtubeId ? youtubeThumb(youtubeId) : null)
    return {
      id: w.id, kind: w.kind, name, title: w.title ?? w.link ?? '',
      date: w.date ?? null, added: w.added ?? w.date ?? '', link: w.link ?? null, youtubeId,
      tags: w.tags ?? [], tickers: w.tickers ?? [], summary: w.summary ?? null,
      thumbnail, avatar,
    }
  })
}

export function youtubeThumb(youtubeId: string): string {
  return `https://i.ytimg.com/vi/${youtubeId}/hqdefault.jpg`
}

export interface LibraryState {
  /** Feed begins here: the first open minus 7 days (spec: "the first time a user
   *  opens TC, the News feed loads every new item from the past 7 days"). */
  feedStart?: string
  /** Clear all: every item added to Airtable at or before this is cleared. It is
   *  the newest `added` the window had seen, not the clock, so a computer whose
   *  clock runs fast cannot hide items that arrive after the click. */
  clearedAt?: string
  /** Items dismissed one at a time since the last Clear all. */
  dismissed?: string[]
  /** Saved (★) item ids, most recently saved first. */
  saved?: string[]
  /** Toolbar tags in order. Unset means the default: the top 6 in-use tags. */
  toolbarTags?: string[]
  /** Creators turned off in Sources, as sourceKey()s. Stored as the ones
   *  turned OFF so a creator new to either base is on by default (Library
   *  updates 11/21, item 2). */
  hiddenSources?: string[]
}

export const FEED_DAYS = 7
export const DEFAULT_TOOLBAR_COUNT = 6
export const MAX_TOOLBAR_TAGS = 8
export const UNDO_MS = 8_000

const DAY_MS = 86_400_000

const ms = (iso: string | null | undefined) => (iso ? Date.parse(iso) : NaN)

/** A first open sets where the feed begins. */
export function ensureFeedStart(state: LibraryState | undefined, now: number): LibraryState {
  const s = state ?? {}
  return s.feedStart ? s : { ...s, feedStart: new Date(now - FEED_DAYS * DAY_MS).toISOString() }
}

/**
 * The News feed, newest first: items dated on or after the feed's start that
 * haven't been cleared. Membership is by Date (so an old video Justin back-fills
 * into the base doesn't land in everyone's feed as "new"); clearing is by when
 * the record was added (so a video dated yesterday but added after a Clear all
 * still shows up).
 */
export function feedItems(items: LibraryItem[], state: LibraryState | undefined): LibraryItem[] {
  const start = ms(state?.feedStart)
  const cleared = ms(state?.clearedAt)
  const dismissed = new Set(state?.dismissed ?? [])
  const hidden = new Set(state?.hiddenSources ?? [])
  return items.filter(i => {
    if (dismissed.has(i.id)) return false
    if (hidden.size && hidden.has(sourceKey(i.kind, i.name))) return false
    const d = ms(i.date ?? i.added)
    if (!isNaN(start) && !(d >= start)) return false
    if (!isNaN(cleared) && ms(i.added) <= cleared) return false
    return true
  })
}

/**
 * Sources: a creator is identified by kind and name, so a creator with both a
 * YouTube channel and a Substack can be turned off in one list and kept in
 * the other. Case and spacing don't matter.
 */
export function sourceKey(kind: LibraryKind, name: string | null | undefined): string {
  return `${kind}:${(name ?? '').trim().replace(/\s+/g, ' ').toLowerCase()}`
}

export interface SourceEntry { key: string; name: string; count: number }

/** Every creator with at least one record, split into Videos and Articles,
 *  A to Z. */
export function sourceList(items: LibraryItem[]): Record<LibraryKind, SourceEntry[]> {
  const maps: Record<LibraryKind, Map<string, SourceEntry>> = { video: new Map(), article: new Map() }
  for (const i of items) {
    const key = sourceKey(i.kind, i.name)
    const e = maps[i.kind].get(key)
    if (e) e.count++
    else maps[i.kind].set(key, { key, name: (i.name ?? '').trim() || '(no creator)', count: 1 })
  }
  const sorted = (m: Map<string, SourceEntry>) =>
    Array.from(m.values()).sort((a, b) => a.name.localeCompare(b.name, undefined, { sensitivity: 'base' }))
  return { video: sorted(maps.video), article: sorted(maps.article) }
}

/** Save the Sources choices. A creator turned off but with no records right
 *  now stays off, so it doesn't come back on by itself when it posts again. */
export function setHiddenSources(state: LibraryState | undefined, hidden: string[], items: LibraryItem[]): LibraryState {
  const s = state ?? {}
  const present = new Set(items.map(i => sourceKey(i.kind, i.name)))
  const keep = (s.hiddenSources ?? []).filter(k => !present.has(k))
  const next = Array.from(new Set([...hidden, ...keep]))
  if (next.length === 0) { const { hiddenSources: _drop, ...rest } = s; return rest }
  return { ...s, hiddenSources: next }
}

export function dismiss(state: LibraryState | undefined, id: string): LibraryState {
  const s = state ?? {}
  const dismissed = s.dismissed ?? []
  return dismissed.includes(id) ? s : { ...s, dismissed: [...dismissed, id] }
}

export function undismiss(state: LibraryState | undefined, id: string): LibraryState {
  const s = state ?? {}
  return { ...s, dismissed: (s.dismissed ?? []).filter(x => x !== id) }
}

/**
 * Clear all. Moves the watermark to the newest item seen and drops the
 * individual dismissals it now covers, so the synced document stays small
 * however long the Library is used.
 */
export function clearAll(state: LibraryState | undefined, items: LibraryItem[]): LibraryState {
  const s = state ?? {}
  let newest = ms(s.clearedAt)
  for (const i of items) { const a = ms(i.added); if (!(a <= newest)) newest = a }
  if (isNaN(newest)) return s
  const clearedAt = new Date(newest).toISOString()
  const byId = new Map(items.map(i => [i.id, i]))
  const dismissed = (s.dismissed ?? []).filter(id => {
    const it = byId.get(id)
    return it != null && ms(it.added) > newest
  })
  return { ...s, clearedAt, dismissed }
}

/** Undo a Clear all: restore the previous watermark and dismissals. */
export function restoreFeed(state: LibraryState | undefined, before: LibraryState | undefined): LibraryState {
  return { ...(state ?? {}), clearedAt: before?.clearedAt, dismissed: before?.dismissed ?? [] }
}

export function isSaved(state: LibraryState | undefined, id: string): boolean {
  return (state?.saved ?? []).includes(id)
}

export function toggleSave(state: LibraryState | undefined, id: string): LibraryState {
  const s = state ?? {}
  const saved = s.saved ?? []
  return saved.includes(id) ? { ...s, saved: saved.filter(x => x !== id) } : { ...s, saved: [id, ...saved] }
}

/** Drop ids that no longer exist in either base (a record deleted in Airtable). */
export function savedItems(items: LibraryItem[], state: LibraryState | undefined): LibraryItem[] {
  const byId = new Map(items.map(i => [i.id, i]))
  return (state?.saved ?? []).map(id => byId.get(id)).filter((i): i is LibraryItem => i != null)
}

/** The default toolbar: the most-used in-use tags (tags arrive sorted by count). */
export function defaultToolbar(tags: TagCount[]): string[] {
  return tags.slice(0, DEFAULT_TOOLBAR_COUNT).map(t => t.tag)
}

/**
 * The toolbar as shown: the user's tags (or the default) that are in use right
 * now. A saved tag that drops to zero records is hidden but kept, so it comes
 * back by itself if records use it again (spec section 7).
 */
export function visibleToolbar(state: LibraryState | undefined, tags: TagCount[]): string[] {
  const inUse = new Map(tags.map(t => [t.tag.toLowerCase(), t.tag]))
  const chosen = state?.toolbarTags ?? defaultToolbar(tags)
  const out: string[] = []
  for (const t of chosen) {
    const canon = inUse.get(t.toLowerCase())
    if (canon && !out.includes(canon)) out.push(canon)
  }
  return out.slice(0, MAX_TOOLBAR_TAGS)
}

export function hasTag(item: LibraryItem, tag: string): boolean {
  const t = tag.toLowerCase()
  return item.tags.some(x => x.toLowerCase() === t)
}

export function byKind(items: LibraryItem[], kind: KindFilter): LibraryItem[] {
  return kind === 'all' ? items : items.filter(i => i.kind === kind)
}

/**
 * Search across the whole archive: Title, creator, Summary and Tickers. Every
 * word must match somewhere. A symbol ("NVDA" or "$NVDA") matches the Tickers
 * field exactly; tickers are never parsed out of titles or summaries.
 */
// Lower-cased search text, built once per item (the archive is ~36k items, and
// rebuilding it on every keystroke was most of the search's cost).
const haystacks = new WeakMap<LibraryItem, string>()
function haystack(i: LibraryItem): string {
  let h = haystacks.get(i)
  if (h === undefined) { h = `${i.title}\n${i.name}\n${i.summary ?? ''}`.toLowerCase(); haystacks.set(i, h) }
  return h
}

export function search(items: LibraryItem[], query: string): LibraryItem[] {
  const words = query.trim().split(/\s+/).filter(Boolean).map(w => ({
    word: w.toLowerCase(), sym: w.replace(/^\$/, '').toUpperCase(), tickerOnly: w.startsWith('$'),
  }))
  if (words.length === 0) return items
  return items.filter(i => words.every(w => {
    if (w.sym && i.tickers.includes(w.sym)) return true
    if (w.tickerOnly) return false   // "$NVDA" means the ticker, not the word
    return haystack(i).includes(w.word)
  }))
}

/** Results for an active search and/or tag, newest first, across the archive. */
export function results(items: LibraryItem[], opts: { query: string; tag: string | null; kind: KindFilter }): LibraryItem[] {
  let out = byKind(items, opts.kind)
  if (opts.tag) out = out.filter(i => hasTag(i, opts.tag!))
  return search(out, opts.query)
}

/**
 * Row time. Today: "08:00". Before today: "11/7/26 08:00" — M/D/YY, never a
 * weekday name (spec section 2). 24-hour, in the browser's zone like every
 * other TC timestamp.
 */
export function formatLibraryTime(iso: string | null, now: Date = new Date()): string {
  if (!iso) return ''
  const d = parseEt(iso)
  if (isNaN(d.getTime())) return ''
  // Eastern, like every other clock in TC, whatever zone the computer is in.
  const time = d.toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit', hourCycle: 'h23', timeZone: ET_ZONE })
  if (etDateString(d) === etDateString(now)) return time
  return `${d.toLocaleDateString('en-US', { month: 'numeric', day: 'numeric', year: '2-digit', timeZone: ET_ZONE })} ${time}`
}

/** Preview line date: "Nov 14, 2026". */
export function formatLibraryDate(iso: string | null): string {
  if (!iso) return ''
  const d = parseEt(iso)
  if (isNaN(d.getTime())) return ''
  return d.toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric', timeZone: ET_ZONE })
}

/**
 * The official YouTube embed on youtube.com, not youtube-nocookie.com: the
 * nocookie domain is built not to use the viewer's YouTube cookies, which is
 * exactly what carries a Premium sign-in (ad-free) over from Chrome.
 */
export function embedUrl(youtubeId: string, autoplay = true): string {
  const p = new URLSearchParams({ rel: '0', playsinline: '1' })
  if (autoplay) p.set('autoplay', '1')
  return `https://www.youtube.com/embed/${encodeURIComponent(youtubeId)}?${p}`
}

/** Airtable rich text arrives as Markdown. The preview shows it as plain
 *  paragraphs: markers stripped, links kept as their text. */
export function plainSummary(md: string | null | undefined): string {
  if (!md) return ''
  return md
    .replace(/!\[[^\]]*\]\([^)]*\)/g, '')
    .replace(/\[([^\]]+)\]\([^)]*\)/g, '$1')
    .replace(/^#{1,6}\s+/gm, '')
    .replace(/^\s*[-*+]\s+/gm, '• ')
    .replace(/(\*\*|__)(.*?)\1/g, '$2')
    .replace(/(^|[^*])\*(?!\s)([^*]+)\*/g, '$1$2')
    .replace(/`([^`]+)`/g, '$1')
    .replace(/\n{3,}/g, '\n\n')
    .trim()
}

/**
 * Library pane sizes (Justin, 11/21: "let the user resize these areas"):
 * top = the preview's share of the height, feed = the feed's share of the
 * bottom row's width. Kept per computer, since screens differ.
 */
export interface LibraryLayout { top: number; feed: number }
export const DEFAULT_LIBRARY_LAYOUT: LibraryLayout = { top: 0.55, feed: 0.66 }
const clamp = (v: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, v))
export function clampLayout(l: Partial<LibraryLayout> | null | undefined): LibraryLayout {
  const top = typeof l?.top === 'number' && isFinite(l.top) ? l.top : DEFAULT_LIBRARY_LAYOUT.top
  const feed = typeof l?.feed === 'number' && isFinite(l.feed) ? l.feed : DEFAULT_LIBRARY_LAYOUT.feed
  return { top: clamp(top, 0.2, 0.8), feed: clamp(feed, 0.3, 0.85) }
}

/** Long lists are drawn this many rows at a time; more as you scroll. */
export const LIST_PAGE = 100
