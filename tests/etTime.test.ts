import { describe, it, expect } from 'vitest'
import { parseEt, etDateString, etMidnight, etSinceParam, etWallToDate } from '@/lib/etTime'

// Run under any TZ (the npm script sets one) — the answers must not depend on it.

describe('parseEt', () => {
  it('reads a zone-less time as Eastern wall clock (winter, EST)', () => {
    expect(parseEt('2026-11-30T17:40:45.943').toISOString()).toBe('2026-11-30T22:40:45.943Z')
  })
  it('reads a zone-less time as Eastern wall clock (summer, EDT)', () => {
    expect(parseEt('2026-07-15T09:30:00').toISOString()).toBe('2026-07-15T13:30:00.000Z')
  })
  it('keeps a time that carries a zone exactly as sent', () => {
    expect(parseEt('2026-11-30T21:00:01.7446158Z').toISOString()).toBe('2026-11-30T21:00:01.744Z')
    expect(parseEt('2026-11-27T05:15:20+00:00').toISOString()).toBe('2026-11-27T05:15:20.000Z')
    expect(parseEt('2026-11-30T12:00:00-0500').toISOString()).toBe('2026-11-30T17:00:00.000Z')
    expect(parseEt('Mon, 30 Nov 2026 22:00:00 GMT').toISOString()).toBe('2026-11-30T22:00:00.000Z')
    expect(parseEt('Mon Nov 30 22:00:00 +0000 2026').toISOString()).toBe('2026-11-30T22:00:00.000Z')
  })
  it('reads the M/D/YYYY h:mm:ss AM/PM form as Eastern', () => {
    expect(parseEt('11/30/2026 5:40:51 PM').toISOString()).toBe('2026-11-30T22:40:51.000Z')
  })
  it('passes Dates and numbers through, and keeps invalid input invalid', () => {
    const d = new Date('2026-11-30T22:00:00Z')
    expect(parseEt(d).getTime()).toBe(d.getTime())
    expect(parseEt(d.getTime()).getTime()).toBe(d.getTime())
    expect(isNaN(parseEt('not a time').getTime())).toBe(true)
    expect(isNaN(parseEt('').getTime())).toBe(true)
    expect(isNaN(parseEt(undefined).getTime())).toBe(true)
  })
  it('handles the DST switch days', () => {
    // Nov 1 2026, 01:30 happens twice; either reading is an hour apart, never 2+.
    const t = parseEt('2026-11-01T12:00:00').toISOString()
    expect(t).toBe('2026-11-01T17:00:00.000Z')
    expect(parseEt('2026-03-08T12:00:00').toISOString()).toBe('2026-03-08T16:00:00.000Z')
  })
})

describe('Eastern day helpers', () => {
  it('etDateString matches toDateString on an Eastern computer', () => {
    // 23:30 ET Nov 30 is already Dec 1 in UTC (and in Europe); still Nov 30 here.
    expect(etDateString(new Date('2026-12-01T04:30:00Z'))).toBe('Mon Nov 30 2026')
    expect(etDateString(new Date('2026-11-02T15:00:00Z'))).toBe('Mon Nov 02 2026')
  })
  it('etMidnight is 00:00 Eastern', () => {
    expect(etMidnight(Date.parse('2026-11-30T22:00:00Z')).toISOString()).toBe('2026-11-30T05:00:00.000Z')
    expect(etMidnight(Date.parse('2026-07-15T03:00:00Z')).toISOString()).toBe('2026-07-14T04:00:00.000Z')
  })
  it('etSinceParam prints Eastern wall clock', () => {
    expect(etSinceParam(Date.parse('2026-11-30T22:05:09Z'))).toBe('11/30/2026 17:5:9')
  })
  it('etWallToDate round-trips', () => {
    expect(etWallToDate(2026, 10, 30, 16, 0, 0).toISOString()).toBe('2026-11-30T21:00:00.000Z')
  })
})
