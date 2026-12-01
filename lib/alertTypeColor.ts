// Alert display color. Returned as a HEX string applied via inline style —
// NOT a Tailwind class — because this lives in lib/ which Tailwind's content
// scan doesn't cover, so class names here would be purged from the CSS (that's
// the bug where only filings stayed colored). Inline hex also matches how the
// symbol is already colored (style={{ color: alert.color }}), so the message
// text follows the symbol's color as Justin asked.

// Type → hex (Justin's spec: light-orange Trade Exchange, orange Catalyst,
// blue Filings, purple Press Releases; sensible colors for the rest).
export function alertTypeColorHex(type: string | undefined | null): string {
  switch ((type || '').toLowerCase()) {
    case 'trade_exchange': return '#fdba74' // light orange
    case 'catalyst':       return '#00e676' // bright green (Justin, 9/23: the orange was
                                                //   "the most annoying change since the last update")
    case 'filing':         return '#60a5fa' // light blue
    case 'news':           return '#93c5fd' // pale blue (press releases). Was #2563eb; Justin 12/1:
                                                //   "Headlines my eyes can't see", asked for a lighter
                                                //   blue that pops. A step lighter than filings so the
                                                //   two still read apart (he's colourblind; lightness
                                                //   is what separates them, not hue).
    case 'tweet':          return '#38bdf8' // sky
    case 'tradingview':    return '#34d399' // emerald
    case 'scanner':        return '#22c55e' // green — cyan read as SEC-filing blue to Justin
    case 'price':          return '#4ade80' // green
    case 'rss':            return '#fb7185' // rose
    case 'mail':           return '#5eead4' // teal
    default:               return '#e5e7eb' // light gray
  }
}

const OLD_NEWS_BLUE = '#2563eb'

// The color to render an alert's symbol AND message in — the alert's own color
// when set (live alerts), otherwise the type color (DB/ribbon alerts have no
// per-alert color). Using the SAME value for symbol + message makes them match.
export function alertDisplayColor(alert: { color?: string | null; type?: string | null }): string {
  const c = (alert.color || '').trim()
  // A press release stamped before 12/1 (still in an open copy, or handed over
  // in another copy's timeline snapshot) carries the old dark blue.
  if (c.toLowerCase() === OLD_NEWS_BLUE) return alertTypeColorHex(alert.type)
  return c ? c : alertTypeColorHex(alert.type)
}
