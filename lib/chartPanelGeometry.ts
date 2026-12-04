/**
 * Where the floating chart sits. Justin (12/3): on desktop, laptop and iPad
 * the chart "sometimes ... will appear but it's off screen and it is really
 * difficult to find the 'X' button to close it out."
 *
 * It used to open at a fixed 800×500 at (100,100), wider than an iPad in
 * portrait, and it remembered wherever it was last dragged, including past
 * the edge. Now it opens centered and sized to fit, and a drag, a resize or
 * the window shrinking can never take the header (and its X) off screen.
 */

export interface Box { x: number; y: number; width: number; height: number }

export const CHART_DEFAULT = { width: 800, height: 500 }
export const CHART_MIN = { width: 320, height: 240 }
/** Gap kept between the chart and the window edge. */
export const CHART_MARGIN = 16

/** Centered in the window, at the default size or smaller if it won't fit. */
export function centeredChart(vw: number, vh: number): Box {
  const width = Math.max(Math.min(CHART_MIN.width, vw), Math.min(CHART_DEFAULT.width, vw - 2 * CHART_MARGIN))
  const height = Math.max(Math.min(CHART_MIN.height, vh), Math.min(CHART_DEFAULT.height, vh - 2 * CHART_MARGIN))
  return { width, height, x: Math.round((vw - width) / 2), y: Math.round((vh - height) / 2) }
}

/** Shrink to fit the window, then pull the whole box back inside it. */
export function clampChart(b: Box, vw: number, vh: number): Box {
  const width = Math.min(Math.max(b.width, Math.min(CHART_MIN.width, vw)), vw)
  const height = Math.min(Math.max(b.height, Math.min(CHART_MIN.height, vh)), vh)
  const x = Math.min(Math.max(0, b.x), vw - width)
  const y = Math.min(Math.max(0, b.y), vh - height)
  return { x, y, width, height }
}
