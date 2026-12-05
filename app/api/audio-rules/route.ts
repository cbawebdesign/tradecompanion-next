import { NextResponse } from 'next/server'
import { DEFAULT_RULE_SET, rulesFromAirtable, type AudioRuleSet } from '@/lib/audioRules'
import { audioTokenConfigured, getAudioRecords } from '@/lib/airtableAudioServer'

/**
 * The audio-alert rules for every TC client (lib/audioRules explains them).
 *
 * Source of truth is Justin's Airtable view; until AIRTABLE_AUDIO_TOKEN is set
 * this serves the built-in defaults. Audio files are NOT played from Airtable
 * (its attachment URLs expire after a few hours): each rule points at
 * /api/audio-rules/file?id=<attachment id>, which the CDN caches for good —
 * an attachment id changes whenever the file does.
 *
 * Cached at the CDN for 5 minutes and served stale while it refreshes, so
 * clients pick up Justin's edits within ~15–20 minutes without a reload.
 */
export const dynamic = 'force-dynamic'

export async function GET() {
  const headers = { 'Cache-Control': 'public, s-maxage=300, stale-while-revalidate=86400' }

  if (!audioTokenConfigured()) {
    return NextResponse.json({ ...DEFAULT_RULE_SET, syncedAt: Date.now() } satisfies AudioRuleSet, { headers })
  }

  try {
    const { records, fetchedAt, stale } = await getAudioRecords()
    const { rules, warnings } = rulesFromAirtable(records, att => `/api/audio-rules/file?id=${encodeURIComponent(att.id)}`)
    if (warnings.length) console.warn('[audio-rules]', warnings.join(' | '))
    const body: AudioRuleSet & { warnings: string[]; stale: boolean } = {
      source: 'airtable', rules, syncedAt: fetchedAt, warnings, stale,
    }
    return NextResponse.json(body, { headers })
  } catch (err) {
    // Never had a good copy on this instance. Tell the client so it keeps the
    // copy it already has (it stores the last good one locally).
    console.error('[audio-rules] Airtable unavailable:', (err as Error).message)
    return NextResponse.json({ error: 'audio rules unavailable' }, { status: 503, headers: { 'Cache-Control': 'no-store' } })
  }
}
