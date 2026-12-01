import { describe, it, expect } from 'vitest'
import { readFileSync } from 'fs'
import { join } from 'path'
import { formatClock, formatClockWithDate } from '../lib/formatTime'
import { etWallToDate } from '../lib/etTime'

// Times are shown in Eastern on every computer (11/30), so build them in
// Eastern: today's Eastern date at h:m:s Eastern.
const etToday = () => {
  const p = new Intl.DateTimeFormat('en-CA', { timeZone: 'America/New_York', year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date()).split('-').map(Number)
  return { y: p[0], mo: p[1] - 1, d: p[2] }
}
const at = (h: number, m: number, s = 0, daysAgo = 0) => {
  const t = etToday(); return etWallToDate(t.y, t.mo, t.d - daysAgo, h, m, s)
}

describe('formatClock', () => {
  it('is 24-hour, not AM/PM', () => {
    // "instead of 11:00 PM, just have the UI display 23:00"
    expect(formatClock(at(23, 0, 0))).toBe('23:00:00')
    expect(formatClock(at(11, 30, 0))).toBe('11:30:00')
    expect(formatClock(at(16, 5, 9))).toBe('16:05:09')
  })

  it('renders midnight as 00, never 24', () => {
    // en-US with hour12:false gives "24:00:00" in V8, which reads as tomorrow.
    // hourCycle h23 is what pins this.
    expect(formatClock(at(0, 0, 0))).toBe('00:00:00')
    expect(formatClock(at(0, 5, 12))).toBe('00:05:12')
  })

  it('zero-pads so rows stay aligned', () => {
    // The whole point is column width; a 1-char hour would break it.
    expect(formatClock(at(9, 30, 0))).toBe('09:30:00')
  })

  it('carries no AM/PM marker at all', () => {
    for (const h of [0, 1, 9, 12, 13, 23]) {
      expect(formatClock(at(h, 0, 0))).not.toMatch(/[ap]\.?m\.?/i)
    }
  })

  it('returns empty rather than "Invalid Date"', () => {
    expect(formatClock('not a date')).toBe('')
    expect(formatClock(NaN)).toBe('')
  })
})

describe('formatClockWithDate', () => {
  it('leaves today time-only', () => {
    expect(formatClockWithDate(at(14, 2, 3))).toBe('14:02:03')
  })

  it('prefixes an older row with MM/DD/YY', () => {
    expect(formatClockWithDate(at(21, 4, 5, 3))).toMatch(/^\d{2}\/\d{2}\/\d{2} 21:04:05$/)
  })
})

describe('Eastern on every computer', () => {
  it('shows the Eastern clock for an instant, whatever the zone', () => {
    // 22:40:45Z on Nov 30 is 17:40:45 Eastern (EST).
    expect(formatClock(new Date('2026-11-30T22:40:45Z'))).toBe('17:40:45')
    // A zone-less server time is Eastern wall clock already.
    expect(formatClock('2026-11-30T17:40:45.943')).toBe('17:40:45')
  })
})

describe('one formatter, not four', () => {
  it('no component still formats a clock inline', () => {
    // It was copied into four files; changing it in three of them is the bug
    // this prevents.
    for (const f of ['AlertBar.tsx', 'AlertsPage.tsx', 'Watchlist.tsx', 'MonitorPage.tsx']) {
      const src = readFileSync(join(__dirname, '..', 'components', f), 'utf8')
      expect(src).not.toContain('toLocaleTimeString')
    }
  })
})
