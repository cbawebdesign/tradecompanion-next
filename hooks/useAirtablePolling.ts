"use client"

// Airtable Direct API — replaces broken miniextensions RSS feeds
// Polls 3 views from Justin's "RSS DB" Airtable base:
//   - TC - YouTube (videos from trading YouTubers)
//   - TC - Substack (substack articles)
//   - TC - Articles (general articles)
//
// Each new record becomes an alert in the alert bar.

import { useEffect, useRef } from 'react'
import { useStore } from '@/store/useStore'
import { prevMarketCloseISO } from '@/lib/marketCalendar'
import { resolveReportSymbol } from '@/lib/reportSymbol'
import type { Alert } from '@/types'
import { parseEt } from '@/lib/etTime'

const AIRTABLE_BASE_ID = 'appeLF4Ky4hRGHUpH'
const AIRTABLE_TABLE_ID = 'tblJkVNN7iwtlb3WJ'
const AIRTABLE_API = `https://api.airtable.com/v0/${AIRTABLE_BASE_ID}/${AIRTABLE_TABLE_ID}`

// Justin's TC views
const VIEWS = [
  { viewId: 'viwvIDrUsiBwiKJ1j', name: 'YouTube', alertSymbol: 'YT', color: '#FF6719', type: 'rss' as const },  // match SUB (Justin: make YT the same as Substack)
  { viewId: 'viw5JrpSlgZx4eoSc', name: 'Substack', alertSymbol: 'SUB', color: '#FF6719', type: 'rss' as const },
  { viewId: 'viwlz9QFqMEtwdrWl', name: 'Articles', alertSymbol: 'NEWS', color: '#4FC3F7', type: 'mail' as const },
]

const POLL_INTERVAL_MS = 60_000   // 60 seconds — Justin wants near-real-time on YT/Substack/News
const INITIAL_DELAY_MS = 8_000    // wait for other hooks to finish

// Module-level state to survive React remounts
const seenGuids = new Set<string>()
let hasInitiallyFetched = false

// Airtable token — baked in at build time via NEXT_PUBLIC_AIRTABLE_TOKEN env var
const AIRTABLE_TOKEN = process.env.NEXT_PUBLIC_AIRTABLE_TOKEN || ''


export function useAirtablePolling() {
  const { addAlert, addAlerts } = useStore()

  useEffect(() => {
    if (!AIRTABLE_TOKEN) {
      console.log('Airtable: no token set (NEXT_PUBLIC_AIRTABLE_TOKEN)')
      return
    }
    const token = AIRTABLE_TOKEN

    let cancelled = false

    async function fetchView(view: typeof VIEWS[0], isInitial: boolean) {
      try {
        // Cutoff = previous market close (4 PM ET on the previous trading day).
        // Without this Airtable returned the latest N records regardless of
        // age, so on light-volume sources (Substack/YT over a weekend) the
        // backfill spanned multiple days. Justin: "RSS backfilled for multiple
        // days instead of just pulling stuff since the previous close."
        const cutoffISO = prevMarketCloseISO()

        const params = new URLSearchParams({
          view: view.viewId,
          // Initial backfill: pull the full session (bounded by the IS_AFTER
          // date filter below, so this can't drag in multiple days). The old
          // cap of 5 silently truncated legit items behind the date filter —
          // Justin saw the RSS backfill miss an entry. Polls stay at 20 (just
          // new items since last seen).
          maxRecords: isInitial ? '100' : '20',
          'sort[0][field]': 'pubDate',
          'sort[0][direction]': 'desc',
          // Server-side filter — much cheaper than fetching then filtering, and
          // works around the maxRecords cap eating items behind older ones.
          filterByFormula: `IS_AFTER({pubDate}, '${cutoffISO}')`,
        })

        const response = await fetch(`${AIRTABLE_API}?${params}`, {
          headers: { 'Authorization': `Bearer ${token}` },
        })

        if (!response.ok) {
          if (response.status === 401) console.error('Airtable: invalid token')
          else if (response.status === 429) console.log('Airtable: rate limited, will retry next poll')
          return
        }

        const data = await response.json()
        const records = data.records || []

        const batch: Alert[] = []
        for (const record of records) {
          const f = record.fields
          const guid = f.guid || record.id
          if (seenGuids.has(guid)) continue
          seenGuids.add(guid)

          const title = f.title || ''
          const creator = f.creator || f['dc:creator'] || ''
          const link = f.link || ''
          const pubDate = f.pubDate ? parseEt(f.pubDate) : new Date()

          // The ticker lives in `creator`, not `title`. Justin's bots write a row
          // as creator="MSS", title="China", and TC composes "MSS: China" — which
          // is the string he showed in the spec and the one that has to be parsed.
          //
          // Reading `title` alone (the first attempt at this) only ever saw
          // "China", found no colon, and fell back to SUB on every row — which is
          // exactly what he reported still happening.
          //
          // Parsing the composed message keeps the negative cases right too:
          // creator="Rise and Shine" or "Investor's Business Daily" is not
          // ticker-shaped, so those correctly stay on the view placeholder.
          const message = creator ? `${creator}: ${title}` : title
          const parsedSymbol = resolveReportSymbol(message, view.alertSymbol)

          batch.push({
            id: crypto.randomUUID(),
            dedupKey: `at:${guid}`,
            source: 'useAirtablePolling',
            symbol: parsedSymbol,
            message,
            type: view.type,
            color: view.color,
            timestamp: pubDate,
            read: false,
            url: link || undefined,
          })
        }

        if (batch.length > 0) {
          if (isInitial) addAlerts(batch)
          else batch.forEach(a => addAlert(a))
          console.log(`Airtable ${view.name}: ${batch.length} new`)
        }
      } catch (err) {
        console.error(`Airtable ${view.name} error:`, err)
      }
    }

    async function pollAll() {
      if (cancelled) return
      const isInitial = !hasInitiallyFetched
      if (isInitial) hasInitiallyFetched = true

      for (const view of VIEWS) {
        if (cancelled) break
        await fetchView(view, isInitial)
      }
    }

    // Cap seen guids to prevent memory growth
    if (seenGuids.size > 1000) {
      const arr = Array.from(seenGuids)
      seenGuids.clear()
      arr.slice(-500).forEach(g => seenGuids.add(g))
    }

    const initTimer = setTimeout(pollAll, INITIAL_DELAY_MS)
    const interval = setInterval(pollAll, POLL_INTERVAL_MS)

    return () => {
      cancelled = true
      clearTimeout(initTimer)
      clearInterval(interval)
    }
  }, [addAlert, addAlerts])
}
