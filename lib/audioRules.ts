// Audio alert rules — which sound an alert makes.
//
// Justin's spec (Audio Notifications + tc-audio-alerts-scope): rules live in
// Airtable so he can add, change or remove sounds without a code change. Each
// TC alert type has ONE mode record (ALL / MOST / SOME / NONE) and, for MOST
// and SOME, keyword records:
//
//   ALL   play the mode record's sound for every alert of the type
//   MOST  a keyword match plays that keyword's sound, otherwise the mode's
//   SOME  a keyword match plays that keyword's sound, otherwise nothing
//   NONE  silent
//
// Keywords are case-insensitive substrings; the longest match wins ("S-1/A"
// beats "S-1"); at most one sound per alert; a type with no records is silent.
//
// This file is pure (no DOM, no store) so it can be tested directly. Playback
// lives in lib/alertAudio.ts, the Airtable sync in app/api/audio-rules.

/** The alert types as Justin names them in Airtable ("TC Alert Type"). */
export type TcAudioType =
  | 'Press Release'
  | 'Catalyst PR'
  | 'Filing'
  | 'TC Price Alert'
  | 'Webhook'
  | 'Scanner'
  | 'Halts'
  | 'Trade Exchange'

export type AudioMode = 'ALL' | 'MOST' | 'SOME' | 'NONE'
const MODES: AudioMode[] = ['ALL', 'MOST', 'SOME', 'NONE']

export interface AudioRule {
  /** Airtable record id, or a stable id for the built-in defaults. */
  id: string
  tcType: TcAudioType
  /** A mode (ALL/MOST/SOME/NONE) or a keyword to look for in the message. */
  message: string
  /**
   * What to play: a URL TC serves (/api/audio-rules/file?id=…), or
   * `builtin:<name>` for the placeholder tones used until Airtable is
   * connected. Absent = no clip.
   */
  audioUrl?: string
  /** Say the ticker (spelled out) before the clip. Price alerts add the level. */
  readSymbol: boolean
}

export interface AudioRuleSet {
  /** 'airtable' once the sync works; 'default' = the built-in rules below. */
  source: 'airtable' | 'default'
  rules: AudioRule[]
  /** When the server built this copy (ms). */
  syncedAt: number
}

/** The user-facing on/off switches (timeline header). Trade Exchange is left out for now. */
export type AudioCategory =
  | 'pressReleases'
  | 'catalysts'
  | 'filings'
  | 'priceAlerts'
  | 'webhooks'
  | 'scanner'
  | 'halts'

export const AUDIO_CATEGORIES: { key: AudioCategory; label: string; tcType: TcAudioType }[] = [
  { key: 'pressReleases', label: 'Press Releases', tcType: 'Press Release' },
  { key: 'catalysts', label: 'Catalyst Releases', tcType: 'Catalyst PR' },
  { key: 'filings', label: 'Filings', tcType: 'Filing' },
  { key: 'priceAlerts', label: 'Price Alerts', tcType: 'TC Price Alert' },
  { key: 'webhooks', label: 'Webhooks', tcType: 'Webhook' },
  { key: 'scanner', label: 'Scanner', tcType: 'Scanner' },
  { key: 'halts', label: 'Halts', tcType: 'Halts' },
]

export function defaultAudioCategories(): Record<AudioCategory, boolean> {
  const out = {} as Record<AudioCategory, boolean>
  for (const c of AUDIO_CATEGORIES) out[c.key] = true
  return out
}

/** TC's internal alert type → Justin's Airtable type. Unlisted types never sound. */
const ALERT_TYPE_TO_TC: Record<string, TcAudioType> = {
  news: 'Press Release',
  catalyst: 'Catalyst PR',
  filing: 'Filing',
  price: 'TC Price Alert',
  tradingview: 'Webhook',
  scanner: 'Scanner',
  halt: 'Halts', // the halt alerts being built; no such alert type exists yet
  trade_exchange: 'Trade Exchange',
}

/**
 * Halt alerts arrive as TradingView alerts: the worker's HaltAlertService
 * delivers through the same path as a webhook, and Justin's own halt bot posts
 * to TC's TradingView webhook. Both use the bot's title format:
 *
 *   "GMM -- Halted Up -- 1st Halt -- $22,916,368 in volume"
 *   "GMM -- News Pending -- Resumption TBD"
 *   "GMM -- News Pending -- Est. Resumption 7:30 AM"
 *
 * so a TradingView alert with one of these titles is a Halt for audio purposes.
 */
const HALT_TITLE = /^\s*\S+\s+--\s+(?:Halted(?:\s+(?:Up|Down))?\s+--\s+\d+(?:st|nd|rd|th)\s+Halt\b|News Pending\s+--\s+(?:Resumption TBD|Est\. Resumption)\b)/i

export function isHaltMessage(message: string | undefined): boolean {
  return !!message && HALT_TITLE.test(message)
}

export function tcAudioTypeFor(alertType: string, message?: string): TcAudioType | null {
  if (alertType === 'tradingview' && isHaltMessage(message)) return 'Halts'
  return ALERT_TYPE_TO_TC[alertType] ?? null
}

export function categoryFor(tcType: TcAudioType): AudioCategory | null {
  return AUDIO_CATEGORIES.find(c => c.tcType === tcType)?.key ?? null
}

/**
 * Types that read the symbol aloud when Airtable has no "Read Symbol" column.
 * Empty for phase 1: on the Dec 2 call Chris and Justin agreed to ship simple
 * per-category sounds first and leave ticker/price speech for later. A record
 * can still opt in with a ticked "Read Symbol" checkbox. Justin's PDF lists
 * Press Release, Filing, TC Price Alert and Halts for when speech comes back.
 */
const READS_SYMBOL_BY_DEFAULT = new Set<TcAudioType>([])

export function readsSymbolByDefault(tcType: TcAudioType): boolean {
  return READS_SYMBOL_BY_DEFAULT.has(tcType)
}

/**
 * Built-in rules, used until the Airtable sync is connected (and as the last
 * resort if it has never succeeded). They follow Justin's "Audio Alert System
 * Basics" list; the `builtin:` sounds are placeholder tones standing in for
 * scanner.wav, offering.wav, pp.wav, shelf.wav, halt.wav and a price-alert sound.
 * No speech in phase 1 (see READS_SYMBOL_BY_DEFAULT).
 */
export const DEFAULT_AUDIO_RULES: AudioRule[] = [
  { id: 'default-scanner', tcType: 'Scanner', message: 'ALL', audioUrl: 'builtin:scanner', readSymbol: false },
  { id: 'default-webhook', tcType: 'Webhook', message: 'NONE', readSymbol: false },
  { id: 'default-catalyst', tcType: 'Catalyst PR', message: 'NONE', readSymbol: false },
  { id: 'default-pr', tcType: 'Press Release', message: 'SOME', readSymbol: false },
  { id: 'default-pr-offering', tcType: 'Press Release', message: 'offering', audioUrl: 'builtin:offering', readSymbol: false },
  { id: 'default-pr-pp', tcType: 'Press Release', message: 'private placement', audioUrl: 'builtin:pp', readSymbol: false },
  { id: 'default-filing', tcType: 'Filing', message: 'SOME', readSymbol: false },
  { id: 'default-filing-s3', tcType: 'Filing', message: 'S-3', audioUrl: 'builtin:shelf', readSymbol: false },
  { id: 'default-price', tcType: 'TC Price Alert', message: 'ALL', audioUrl: 'builtin:price', readSymbol: false },
  { id: 'default-halt', tcType: 'Halts', message: 'ALL', audioUrl: 'builtin:halt', readSymbol: false },
]

export const DEFAULT_RULE_SET: AudioRuleSet = { source: 'default', rules: DEFAULT_AUDIO_RULES, syncedAt: 0 }

function asMode(message: string): AudioMode | null {
  const m = message.trim().toUpperCase()
  return (MODES as string[]).includes(m) ? (m as AudioMode) : null
}

function escapeRegExp(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
}

/**
 * Does `keyword` occur in `message`? Case-insensitive substring — except for
 * filings, where a keyword is a form code and must match a WHOLE code: "S-1"
 * must not fire on "S-11", nor "F-1" on "F-10". ("S-1" still matches inside
 * "S-1/A"; the longest-keyword rule then picks the S-1/A record if there is one.)
 */
export function keywordMatches(tcType: TcAudioType, keyword: string, message: string): boolean {
  const k = keyword.trim()
  if (!k) return false
  if (tcType === 'Filing') {
    return new RegExp(`(^|[^A-Za-z0-9])${escapeRegExp(k)}(?![A-Za-z0-9])`, 'i').test(message)
  }
  return message.toLowerCase().includes(k.toLowerCase())
}

/** One thing the player does, in order. */
export type AudioStep = { kind: 'speak'; text: string } | { kind: 'clip'; url: string }

export interface AudioPlan {
  category: AudioCategory | null
  tcType: TcAudioType
  rule: AudioRule
  steps: AudioStep[]
}

/** "AAPL" → "A A P L", so speech spells the ticker instead of saying a word. */
export function spellSymbol(symbol: string): string {
  return symbol.toUpperCase().replace(/[^A-Z0-9.]/g, '').split('').join(' ')
}

/**
 * A price read as money, not a raw number: 4.25 → "4 dollars and 25 cents",
 * 12 → "12 dollars", 0.85 → "85 cents", 0.0451 → "4.51 cents".
 */
export function priceWords(price: number): string {
  if (!isFinite(price) || price < 0) return ''
  if (price < 1) {
    const cents = Math.round(price * 10000) / 100
    return `${Number.isInteger(cents) ? cents : cents.toFixed(2).replace(/0$/, '')} cent${cents === 1 ? '' : 's'}`
  }
  const totalCents = Math.round(price * 100)
  const dollars = Math.floor(totalCents / 100)
  const cents = totalCents % 100
  const d = `${dollars} dollar${dollars === 1 ? '' : 's'}`
  return cents ? `${d} and ${cents} cent${cents === 1 ? '' : 's'}` : d
}

/**
 * Which rule an alert hits and what to play, or null for silence. Does not look
 * at the user's switches, pause or the alert's age — the player does that.
 * `opts.price` is the level for a price alert (read after the symbol).
 */
export function resolveAudio(
  alert: { type: string; symbol?: string; message?: string },
  rules: AudioRule[],
  opts: { price?: number } = {},
): AudioPlan | null {
  const tcType = tcAudioTypeFor(alert.type, alert.message)
  if (!tcType) return null

  // Halts arrive as TradingView webhooks, and Justin's table maps them that
  // way: Webhook rules keyed "Halted Up" / "Halted Down". So when the table has
  // no Halts records, a halt is matched against the Webhook rules. It stays in
  // the Halts category, so the Halts switch still mutes it.
  const ruleType: TcAudioType = tcType === 'Halts' && !rules.some(r => r.tcType === 'Halts') ? 'Webhook' : tcType
  const typeRules = rules.filter(r => r.tcType === ruleType)
  const modeRule = typeRules.find(r => asMode(r.message))
  if (!modeRule) return null // type not in Airtable: play nothing
  const mode = asMode(modeRule.message)!
  if (mode === 'NONE') return null

  let chosen: AudioRule | null = null
  if (mode === 'ALL') {
    chosen = modeRule
  } else {
    const message = alert.message || ''
    let best: AudioRule | null = null
    for (const r of typeRules) {
      if (asMode(r.message)) continue
      if (!keywordMatches(ruleType, r.message, message)) continue
      if (!best || r.message.trim().length > best.message.trim().length) best = r
    }
    chosen = best ?? (mode === 'MOST' ? modeRule : null)
  }
  if (!chosen) return null

  const steps: AudioStep[] = []
  const symbol = (alert.symbol || '').trim()
  if (chosen.readSymbol && symbol) {
    let text = spellSymbol(symbol)
    if (tcType === 'TC Price Alert' && typeof opts.price === 'number') {
      const words = priceWords(opts.price)
      if (words) text += `, ${words}`
    }
    steps.push({ kind: 'speak', text })
  }
  if (chosen.audioUrl) steps.push({ kind: 'clip', url: chosen.audioUrl })
  if (steps.length === 0) return null

  return { category: categoryFor(tcType), tcType, rule: chosen, steps }
}

// ── Airtable records → rules ────────────────────────────────────────────────

export interface AirtableAttachment { id: string; url: string; filename?: string; type?: string }
export interface AirtableRecord { id: string; fields: Record<string, unknown> }

const TC_TYPES: TcAudioType[] = ['Press Release', 'Catalyst PR', 'Filing', 'TC Price Alert', 'Webhook', 'Scanner', 'Halts', 'Trade Exchange']

/** Match Airtable's type text loosely ("halt", "Halts", "price alert"…). */
export function parseTcAudioType(raw: unknown): TcAudioType | null {
  const s = String(Array.isArray(raw) ? raw[0] ?? '' : raw ?? '').trim().toLowerCase()
  if (!s) return null
  const exact = TC_TYPES.find(t => t.toLowerCase() === s)
  if (exact) return exact
  if (s.startsWith('halt')) return 'Halts'
  if (s.includes('price')) return 'TC Price Alert'
  if (s.includes('catalyst')) return 'Catalyst PR'
  if (s.includes('press')) return 'Press Release'
  if (s.includes('filing')) return 'Filing'
  if (s.includes('webhook') || s.includes('tradingview')) return 'Webhook'
  if (s.includes('scan')) return 'Scanner'
  if (s.includes('trade exchange')) return 'Trade Exchange'
  return null
}

/**
 * Build rules from Airtable records. `fileUrl` turns an attachment into the URL
 * TC serves it from (Airtable's own URLs expire after a few hours). Records
 * with an unknown type or empty message are skipped; `warnings` says why.
 */
export function rulesFromAirtable(
  records: AirtableRecord[],
  fileUrl: (att: AirtableAttachment) => string,
): { rules: AudioRule[]; warnings: string[] } {
  const rules: AudioRule[] = []
  const warnings: string[] = []
  for (const rec of records) {
    const f = rec.fields || {}
    const tcType = parseTcAudioType(f['TC Alert Type'])
    // Quotes around a keyword ("X Brief") are how it was typed, not part of it.
    const message = String(f['TC Alert Message'] ?? '').trim().replace(/^["'“”‘’]+|["'“”‘’]+$/g, '').trim()
    if (!tcType) { warnings.push(`${rec.id}: unknown TC Alert Type "${String(f['TC Alert Type'] ?? '')}"`); continue }
    if (!message) { warnings.push(`${rec.id}: empty TC Alert Message`); continue }
    // The sound is in the "Attachments" field; in Justin's base "Audio File" is
    // a text column holding the file's name. Whichever is an attachment list wins.
    const files = ([f['Attachments'], f['Audio File']].find(Array.isArray) ?? []) as AirtableAttachment[]
    const att = files.find(a => a && a.id && a.url)
    const readRaw = f['Read Symbol']
    const readSymbol = typeof readRaw === 'boolean' ? readRaw : readsSymbolByDefault(tcType)
    const mode = asMode(message)
    // SOME / NONE mode records never play their own file; keyword, ALL and
    // MOST records do.
    const playsOwnFile = mode === null || mode === 'ALL' || mode === 'MOST'
    if (!att && playsOwnFile && !readSymbol) {
      warnings.push(`${rec.id}: ${tcType} "${message}" has no sound file — skipped`)
      continue
    }
    if (!att && playsOwnFile && readSymbol) {
      // Speech alone is allowed, but a missing file is usually a mistake.
      warnings.push(`${rec.id}: ${tcType} "${message}" has no sound file — will only read the symbol`)
    }
    rules.push({ id: rec.id, tcType, message, audioUrl: att ? fileUrl(att) : undefined, readSymbol })
  }
  for (const t of TC_TYPES) {
    const modes = rules.filter(r => r.tcType === t && asMode(r.message))
    if (modes.length > 1) warnings.push(`${t}: ${modes.length} mode records (ALL/MOST/SOME/NONE); using the first`)
  }
  return { rules, warnings }
}
