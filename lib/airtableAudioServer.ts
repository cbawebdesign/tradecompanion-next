// SERVER ONLY. Reads Justin's audio-rule view from Airtable.
//
// The token (AIRTABLE_AUDIO_TOKEN) is read-only, scoped to this one base, and
// never leaves the server — unlike NEXT_PUBLIC_AIRTABLE_TOKEN, which ships in
// the browser bundle.
//
// Records are cached in module memory for 15 minutes and the last good copy is
// kept if Airtable fails, so a sync outage never silences TC. Airtable allows
// 5 requests/sec per base; at one sync per 15 minutes per server instance (plus
// the CDN caching in front of the routes) we stay far below that.

import type { AirtableAttachment, AirtableRecord } from '@/lib/audioRules'

export const AUDIO_BASE_ID = process.env.AIRTABLE_AUDIO_BASE_ID || 'appzXiLGByDdzpSvp'
export const AUDIO_TABLE_ID = process.env.AIRTABLE_AUDIO_TABLE_ID || 'tbly9Z9zXaTRdKhOf'
export const AUDIO_VIEW_ID = process.env.AIRTABLE_AUDIO_VIEW_ID || 'viwZ44lUqU3QzBEIp'

const TTL_MS = 15 * 60 * 1000

let cache: { records: AirtableRecord[]; fetchedAt: number } | null = null
let inflight: Promise<AirtableRecord[]> | null = null

export function audioTokenConfigured(): boolean {
  return !!process.env.AIRTABLE_AUDIO_TOKEN
}

async function fetchAll(): Promise<AirtableRecord[]> {
  const token = process.env.AIRTABLE_AUDIO_TOKEN
  if (!token) throw new Error('AIRTABLE_AUDIO_TOKEN not set')
  const out: AirtableRecord[] = []
  let offset: string | undefined
  // Every record in this view is live in TC (the "Live in TC" checkbox), so
  // read through the view and nothing else.
  for (let page = 0; page < 20; page++) {
    const params = new URLSearchParams({ view: AUDIO_VIEW_ID, pageSize: '100' })
    if (offset) params.set('offset', offset)
    const res = await fetch(`https://api.airtable.com/v0/${AUDIO_BASE_ID}/${AUDIO_TABLE_ID}?${params}`, {
      headers: { Authorization: `Bearer ${token}` },
      cache: 'no-store',
    })
    if (!res.ok) throw new Error(`Airtable ${res.status}: ${(await res.text()).slice(0, 200)}`)
    const body = await res.json() as { records?: AirtableRecord[]; offset?: string }
    out.push(...(body.records || []))
    offset = body.offset
    if (!offset) break
  }
  return out
}

/**
 * The view's records: fresh if the cache is older than 15 minutes (or `force`),
 * otherwise cached. On failure returns the last good copy; throws only if there
 * has never been one.
 */
/**
 * A forced refresh (an unknown file id, an expired file URL) is allowed at most
 * once a minute. The file route is public, so without this anyone could request
 * made-up ids and have every one trigger a full Airtable read, burning the
 * base's 5 requests/sec limit and locking the token out.
 */
const FORCE_MIN_INTERVAL_MS = 60_000
let lastForcedAt = 0

export async function getAudioRecords(force = false): Promise<{ records: AirtableRecord[]; fetchedAt: number; stale: boolean }> {
  if (force && cache) {
    if (Date.now() - lastForcedAt < FORCE_MIN_INTERVAL_MS) return { ...cache, stale: false }
    lastForcedAt = Date.now()
  }
  if (!force && cache && Date.now() - cache.fetchedAt < TTL_MS) {
    return { ...cache, stale: false }
  }
  try {
    inflight ??= fetchAll().finally(() => { inflight = null })
    const records = await inflight
    cache = { records, fetchedAt: Date.now() }
    return { ...cache, stale: false }
  } catch (err) {
    if (cache) {
      console.warn('[audio-rules] Airtable sync failed, keeping last good copy:', (err as Error).message)
      return { ...cache, stale: true }
    }
    throw err
  }
}

/**
 * Only audio is ever served, with a type we choose. The attachment's own type
 * comes from whoever uploaded it to Airtable; trusting it would let an HTML or
 * SVG file in that table be served from TC's origin.
 */
const AUDIO_TYPES: Record<string, string> = {
  wav: 'audio/wav', mp3: 'audio/mpeg', m4a: 'audio/mp4', aac: 'audio/aac', ogg: 'audio/ogg', oga: 'audio/ogg', webm: 'audio/webm',
}
export function audioTypeOf(att: AirtableAttachment): string | null {
  const t = (att.type || '').toLowerCase().split(';')[0].trim()
  if (t === 'audio/x-wav' || t === 'audio/wave' || t === 'audio/vnd.wave') return 'audio/wav'
  if (Object.values(AUDIO_TYPES).includes(t)) return t
  const ext = (att.filename || '').toLowerCase().split('.').pop() || ''
  return AUDIO_TYPES[ext] ?? null
}
