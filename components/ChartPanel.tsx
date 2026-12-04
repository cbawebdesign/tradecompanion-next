"use client"

import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import { useStore } from '@/store/useStore'
import { centeredChart, clampChart, CHART_MIN, type Box } from '@/lib/chartPanelGeometry'

const viewport = () => ({ vw: window.innerWidth, vh: window.innerHeight })

export function ChartPanel() {
  const { chartMode, toggleChartMode, selectedSymbol, quotes } = useStore()
  const containerRef = useRef<HTMLDivElement>(null)
  const [box, setBox] = useState<Box>({ x: 100, y: 100, width: 800, height: 500 })
  const drag = useRef<{ kind: 'move' | 'resize'; startX: number; startY: number; start: Box } | null>(null)

  const quote = selectedSymbol ? quotes[selectedSymbol] : null

  // Every open starts centered in the window and sized to fit it. It used to
  // remember the last spot, which could be off screen (see chartPanelGeometry).
  // Layout effect so the first painted frame is already in the right place.
  useLayoutEffect(() => {
    if (!chartMode) return
    const { vw, vh } = viewport()
    setBox(centeredChart(vw, vh))
  }, [chartMode])

  // The window shrinking (laptop un-maximized, iPad rotated) pulls it back in.
  useEffect(() => {
    if (!chartMode) return
    const onResize = () => { const { vw, vh } = viewport(); setBox(b => clampChart(b, vw, vh)) }
    window.addEventListener('resize', onResize)
    return () => window.removeEventListener('resize', onResize)
  }, [chartMode])

  // Escape closes it too, for when the X is hard to reach.
  useEffect(() => {
    if (!chartMode) return
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') toggleChartMode() }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [chartMode, toggleChartMode])

  // Drag (header) and resize (corner). Pointer events, so a finger on an iPad
  // works as well as a mouse; the old mouse-only handlers did nothing on touch.
  const startDrag = (kind: 'move' | 'resize') => (e: React.PointerEvent) => {
    if (kind === 'move' && (e.target as HTMLElement).closest('button')) return
    e.preventDefault()
    e.stopPropagation()
    drag.current = { kind, startX: e.clientX, startY: e.clientY, start: box }
    const onMove = (ev: PointerEvent) => {
      const d = drag.current
      if (!d) return
      const dx = ev.clientX - d.startX
      const dy = ev.clientY - d.startY
      const { vw, vh } = viewport()
      setBox(clampChart(d.kind === 'move'
        ? { ...d.start, x: d.start.x + dx, y: d.start.y + dy }
        : {
            ...d.start,
            width: Math.min(Math.max(CHART_MIN.width, d.start.width + dx), vw - d.start.x),
            height: Math.min(Math.max(CHART_MIN.height, d.start.height + dy), vh - d.start.y),
          }, vw, vh))
    }
    const onUp = () => {
      drag.current = null
      document.removeEventListener('pointermove', onMove)
      document.removeEventListener('pointerup', onUp)
      document.removeEventListener('pointercancel', onUp)
    }
    document.addEventListener('pointermove', onMove)
    document.addEventListener('pointerup', onUp)
    document.addEventListener('pointercancel', onUp)
  }

  // Load TradingView widget
  useEffect(() => {
    if (!chartMode || !selectedSymbol || !containerRef.current) return

    const widgetContainer = containerRef.current.querySelector('.tv-widget-container')
    if (!widgetContainer) return

    widgetContainer.innerHTML = ''

    const script = document.createElement('script')
    script.src = 'https://s3.tradingview.com/external-embedding/embed-widget-advanced-chart.js'
    script.type = 'text/javascript'
    script.async = true
    // crossOrigin so a throw inside TradingView's widget reports properly.
    // Without it the browser masks everything as a bare "Script error." with
    // no file, line or stack — which is exactly the undiagnosable report that
    // came in from Safari on 2026-10-21. Their CDN sends
    // Access-Control-Allow-Origin: * (verified), so this costs nothing.
    script.crossOrigin = 'anonymous'
    script.innerHTML = JSON.stringify({
      autosize: true,
      symbol: selectedSymbol,
      interval: 'D',
      timezone: 'America/New_York',
      theme: 'dark',
      style: '1',
      locale: 'en',
      enable_publishing: false,
      allow_symbol_change: true,
      calendar: false,
      support_host: 'https://www.tradingview.com',
      hide_top_toolbar: false,
      hide_legend: false,
      save_image: false,
      hide_volume: false,
      backgroundColor: 'rgba(0, 0, 0, 0)',
    })

    const wrapper = document.createElement('div')
    wrapper.className = 'tradingview-widget-container'
    wrapper.style.height = '100%'
    wrapper.style.width = '100%'

    const innerDiv = document.createElement('div')
    innerDiv.className = 'tradingview-widget-container__widget'
    innerDiv.style.height = '100%'
    innerDiv.style.width = '100%'

    wrapper.appendChild(innerDiv)
    wrapper.appendChild(script)
    widgetContainer.appendChild(wrapper)

    return () => {
      if (widgetContainer) {
        widgetContainer.innerHTML = ''
      }
    }
  }, [chartMode, selectedSymbol])

  if (!chartMode) return null

  return (
    <div
      ref={containerRef}
      className="fixed z-50 glass-panel rounded-lg overflow-hidden shadow-2xl"
      style={{
        left: box.x,
        top: box.y,
        width: box.width,
        height: box.height,
        border: '1px solid var(--border-glass)',
        boxShadow: '0 25px 50px -12px rgba(0, 0, 0, 0.5)'
      }}
    >
      {/* Header - Draggable */}
      <div
        className="glass-header px-3 py-2 flex items-center justify-between cursor-move select-none"
        style={{ touchAction: 'none' }}
        onPointerDown={startDrag('move')}
      >
        <div className="flex items-center gap-3">
          <span className="font-bold" style={{ color: 'var(--accent-primary)' }}>
            {selectedSymbol || 'No Symbol'}
          </span>
          {quote && (
            <span className={quote.change >= 0 ? 'text-green-400' : 'text-red-400'}>
              ${quote.last?.toFixed(2)} ({quote.changePercent >= 0 ? '+' : ''}{quote.changePercent?.toFixed(2)}%)
            </span>
          )}
        </div>
        <button
          onClick={toggleChartMode}
          className="text-gray-400 hover:text-white p-1"
          title="Close chart (Esc)"
        >
          <svg className="w-5 h-5" fill="none" stroke="currentColor" viewBox="0 0 24 24">
            <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M6 18L18 6M6 6l12 12" />
          </svg>
        </button>
      </div>

      {/* Chart Container */}
      <div
        className="tv-widget-container"
        style={{
          height: 'calc(100% - 44px)',
          width: '100%',
          background: 'var(--bg-primary)'
        }}
      >
        {!selectedSymbol && (
          <div className="flex items-center justify-center h-full" style={{ color: 'var(--text-muted)' }}>
            Select a symbol to view chart
          </div>
        )}
      </div>

      {/* Resize Handle */}
      <div
        className="chart-resize-handle absolute bottom-0 right-0 w-4 h-4 cursor-se-resize"
        onPointerDown={startDrag('resize')}
        style={{
          touchAction: 'none',
          background: 'linear-gradient(135deg, transparent 50%, var(--accent-primary) 50%)',
          opacity: 0.5
        }}
      />
    </div>
  )
}
