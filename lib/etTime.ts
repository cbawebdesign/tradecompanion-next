/**
 * Eastern time, whatever the computer's own zone is.
 *
 * Justin, 11/30: his desktop (Eastern) and his laptop (two hours behind) had
 * timelines that would not line up — Clear All on one left alerts on the
 * other, X'd alerts came back, and the same alert showed different times.
 *
 * The server sends most times as Eastern wall clock with no zone on them
 * ("2026-11-30T17:40:45" in AlertsBySymbol, saveTime_et, alertTimeEt, the 40%
 * Scan frame). `new Date()` reads a string like that in the BROWSER's zone, so
 * on the laptop every one of those alerts landed two hours later than it
 * happened, while the feeds that send real UTC times (TradeExchange,
 * TradingView, Substack) landed correctly. Two copies then disagreed about
 * when an alert happened, and Clear All (which works by time) and some of the
 * delete keys (which carry a time) stopped matching between them.
 *
 * The rule here is the one an Eastern-time computer has always applied, which
 * is what the desktop does and what every timestamp in TC was built around:
 *   - a time with a zone (Z, +00:00, -0500, GMT) means exactly that instant;
 *   - a time without one is Eastern wall clock.
 * So every copy now reads every time the way the desktop does, and every copy
 * shows it in Eastern.
 */

export const ET_ZONE = 'America/New_York'

/** A zone or offset at the end of the string: Z, +00:00, -0500, GMT, UTC, EST… */
const HAS_ZONE = /(?:Z|[+-]\d{2}(?::?\d{2})?|\b(?:GMT|UTC|UT|[ECMP][SD]T)(?:[+-]\d{1,4})?(?:\s*\([^)]*\))?)\s*$/i
/** Twitter's created_at puts the year after the offset: "Mon Nov 30 22:00:00 +0000 2026". */
const ZONE_BEFORE_YEAR = /\s[+-]\d{4}\s+\d{4}\s*$/
/** A bare ISO date, which the spec already reads as UTC midnight on every computer. */
const DATE_ONLY = /^\d{4}-\d{2}-\d{2}$/

let partsFmt: Intl.DateTimeFormat | null = null
function etParts(t: number) {
  partsFmt ??= new Intl.DateTimeFormat('en-US', {
    timeZone: ET_ZONE, hourCycle: 'h23',
    year: 'numeric', month: '2-digit', day: '2-digit',
    hour: '2-digit', minute: '2-digit', second: '2-digit', weekday: 'short',
  })
  const p: Record<string, string> = {}
  for (const x of partsFmt.formatToParts(new Date(t))) p[x.type] = x.value
  return {
    year: Number(p.year), month: Number(p.month), day: Number(p.day),
    hour: Number(p.hour) % 24, minute: Number(p.minute), second: Number(p.second),
    weekday: p.weekday,
  }
}

/** Eastern minus UTC at instant t, in ms (−5h in winter, −4h in summer). */
export function etOffsetMs(t: number): number {
  const p = etParts(t)
  const wall = Date.UTC(p.year, p.month - 1, p.day, p.hour, p.minute, p.second)
  return wall - Math.floor(t / 1000) * 1000
}

/** The instant at which the Eastern wall clock reads the given time. */
export function etWallToDate(y: number, mo: number, d: number, h = 0, mi = 0, s = 0, ms = 0): Date {
  const guess = Date.UTC(y, mo, d, h, mi, s, ms)
  let t = guess - etOffsetMs(guess)
  // Near a DST switch the offset at the guess and at the answer can differ.
  const again = guess - etOffsetMs(t)
  if (again !== t) t = again
  return new Date(t)
}

/**
 * Parse a server time the way an Eastern-time computer would. Dates and
 * numbers pass through. An unparseable string gives an Invalid Date, as
 * `new Date()` does, so existing isNaN checks keep working.
 */
export function parseEt(v: string | number | Date | null | undefined): Date {
  if (v instanceof Date) return new Date(v.getTime())
  if (typeof v === 'number') return new Date(v)
  if (typeof v !== 'string') return new Date(NaN)
  const s = v.trim()
  if (!s) return new Date(NaN)
  const local = new Date(s)
  if (isNaN(local.getTime()) || HAS_ZONE.test(s) || ZONE_BEFORE_YEAR.test(s) || DATE_ONLY.test(s)) return local
  // Read as this computer's wall clock; take the same wall clock as Eastern.
  return etWallToDate(
    local.getFullYear(), local.getMonth(), local.getDate(),
    local.getHours(), local.getMinutes(), local.getSeconds(), local.getMilliseconds(),
  )
}

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec']

/**
 * `toDateString()` as an Eastern computer prints it ("Mon Nov 30 2026").
 * Same format as before, so keys built from it still match the ones already
 * saved (deleted alerts) and the ones an older copy still builds.
 */
export function etDateString(v: Date | number = Date.now()): string {
  const p = etParts(typeof v === 'number' ? v : v.getTime())
  return `${p.weekday} ${MONTHS[p.month - 1]} ${String(p.day).padStart(2, '0')} ${p.year}`
}

/** Midnight Eastern at the start of the Eastern day containing t. */
export function etMidnight(t: number = Date.now()): Date {
  const p = etParts(t)
  return etWallToDate(p.year, p.month - 1, p.day)
}

/**
 * "M/D/YYYY H:m:s" in Eastern — the `since` the polling endpoints take. It
 * was built from the computer's own clock, so a laptop two hours behind asked
 * for two hours more than it needed.
 */
export function etSinceParam(v: Date | number): string {
  const p = etParts(typeof v === 'number' ? v : v.getTime())
  return `${p.month}/${p.day}/${p.year} ${p.hour}:${p.minute}:${p.second}`
}
