import { describe, it, expect } from 'vitest'
import { centeredChart, clampChart, CHART_DEFAULT } from '@/lib/chartPanelGeometry'

const inside = (b: { x: number; y: number; width: number; height: number }, vw: number, vh: number) =>
  b.x >= 0 && b.y >= 0 && b.x + b.width <= vw && b.y + b.height <= vh

describe('chart panel placement', () => {
  it('opens centered at the default size on a desktop', () => {
    const b = centeredChart(1920, 1080)
    expect(b).toEqual({ width: CHART_DEFAULT.width, height: CHART_DEFAULT.height, x: 560, y: 290 })
  })

  it('fits an iPad in portrait and landscape, and a small laptop', () => {
    for (const [vw, vh] of [[768, 1024], [1024, 768], [1280, 650], [390, 844]]) {
      const b = centeredChart(vw, vh)
      expect(inside(b, vw, vh)).toBe(true)
      expect(Math.abs(b.x - (vw - b.x - b.width))).toBeLessThanOrEqual(1)
    }
    expect(centeredChart(768, 1024).width).toBe(736)
  })

  it('a drag past any edge keeps the whole panel (and its X) on screen', () => {
    for (const p of [{ x: 5000, y: 5000 }, { x: -400, y: -300 }, { x: 900, y: -10 }]) {
      const b = clampChart({ ...p, width: 800, height: 500 }, 1280, 720)
      expect(inside(b, 1280, 720)).toBe(true)
    }
  })

  it('a resize bigger than the window, or the window shrinking, is pulled back in', () => {
    expect(clampChart({ x: 100, y: 100, width: 3000, height: 2000 }, 1280, 720)).toEqual({ x: 0, y: 0, width: 1280, height: 720 })
    // Opened on a desktop, then the window is narrowed to iPad width.
    const b = clampChart({ x: 560, y: 290, width: 800, height: 500 }, 768, 1024)
    expect(inside(b, 768, 1024)).toBe(true)
  })
})
