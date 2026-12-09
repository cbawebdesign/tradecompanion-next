import { NextRequest, NextResponse } from 'next/server'
import type { AirtableAttachment } from '@/lib/audioRules'
import { audioTokenConfigured, audioTypeOf, getAudioRecords } from '@/lib/airtableAudioServer'

/**
 * Serves one rule's audio file by Airtable attachment id.
 *
 * Airtable attachment URLs expire, so this looks the attachment up in the
 * current records (refreshing them if the id is unknown — a file Justin just
 * uploaded), fetches it, and returns it with an immutable cache header. The
 * CDN then keeps it: Airtable is only hit the first time each file is played
 * anywhere. Only attachments in the audio view can be fetched — this is not a
 * general proxy.
 */
export const dynamic = 'force-dynamic'

const MAX_BYTES = 2 * 1024 * 1024


function findAttachment(records: { fields: Record<string, unknown> }[], id: string): AirtableAttachment | undefined {
  for (const r of records) {
    // Same field choice as rulesFromAirtable: the attachment list, wherever it is.
    const files = [r.fields?.['Attachments'], r.fields?.['Audio File']].find(Array.isArray)
    if (!files) continue
    const att = (files as AirtableAttachment[]).find(a => a?.id === id)
    if (att) return att
  }
  return undefined
}

export async function GET(request: NextRequest) {
  const id = request.nextUrl.searchParams.get('id') || ''
  if (!/^att[A-Za-z0-9]{6,32}$/.test(id)) {
    return NextResponse.json({ error: 'bad id' }, { status: 400 })
  }
  if (!audioTokenConfigured()) {
    return NextResponse.json({ error: 'audio sync not configured' }, { status: 404 })
  }

  try {
    let { records } = await getAudioRecords()
    let att = findAttachment(records, id)
    if (!att) {
      ;({ records } = await getAudioRecords(true))
      att = findAttachment(records, id)
    }
    if (!att) return NextResponse.json({ error: 'not found' }, { status: 404 })
    const contentType = audioTypeOf(att)
    if (!contentType) return NextResponse.json({ error: 'not an audio file' }, { status: 415 })

    let res = await fetch(att.url, { cache: 'no-store' })
    if (res.status === 403 || res.status === 410) {
      // Signed URL expired between syncs: refresh once and retry.
      ;({ records } = await getAudioRecords(true))
      att = findAttachment(records, id)
      if (!att) return NextResponse.json({ error: 'not found' }, { status: 404 })
      res = await fetch(att.url, { cache: 'no-store' })
    }
    if (!res.ok) return NextResponse.json({ error: `upstream ${res.status}` }, { status: 502 })
    if (Number(res.headers.get('content-length') || 0) > MAX_BYTES) {
      return NextResponse.json({ error: 'file too large' }, { status: 413 })
    }

    const buf = await res.arrayBuffer()
    if (buf.byteLength > MAX_BYTES) return NextResponse.json({ error: 'file too large' }, { status: 413 })

    return new NextResponse(buf, {
      headers: {
        'Content-Type': contentType,
        'X-Content-Type-Options': 'nosniff',
        'Content-Security-Policy': "default-src 'none'; sandbox",
        'Cache-Control': 'public, max-age=31536000, s-maxage=31536000, immutable',
      },
    })
  } catch (err) {
    console.error('[audio-rules/file]', (err as Error).message)
    return NextResponse.json({ error: 'unavailable' }, { status: 503 })
  }
}
