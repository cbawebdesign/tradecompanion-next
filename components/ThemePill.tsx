"use client"

import { fmtPct, pctChangeClass, pillColors } from '@/lib/themePerformance'

/**
 * One theme pill. Shared by the Data Ribbon and the starred themes on the
 * Flagged list, so the two always look the same.
 *
 * The name keeps its own hashed colour ("Convenience Economy" is the same
 * colour on every symbol); only the % takes the green/red the watchlists use.
 * Justin (11/4): "'Convenience Economy' would still be the same color ... but
 * the '+5.7%' of the pill would display in green."
 *
 * size="lg" is the starred pills on the Flagged list, about 20% bigger.
 * Justin (12/3): "make the pill roughly 20% bigger ... Keep the same size in
 * the data ribbon though."
 */
const SIZES = {
  md: 'gap-1 px-1.5 text-[11px] leading-[18px]',
  lg: 'gap-1.5 px-2 text-[13px] leading-[22px]',
} as const

export function ThemePill({ theme, today, count, onClick, title, size = 'md' }: {
  theme: string
  today?: number | null
  count?: number | null
  onClick: () => void
  title?: string
  size?: keyof typeof SIZES
}) {
  const c = pillColors(theme)
  return (
    <button type="button"
      onClick={(e) => { e.stopPropagation(); onClick() }}
      className={`inline-flex items-center rounded-full font-medium hover:brightness-125 ${SIZES[size]}`}
      style={{ background: c.background, color: c.color, border: `1px solid ${c.border}` }}
      title={title ?? `${theme}${count ? ` · ${count} stocks` : ''} — click for performance`}>
      {theme}
      {today != null && <span className={`font-mono ${pctChangeClass(today)}`}>{fmtPct(today)}</span>}
    </button>
  )
}
