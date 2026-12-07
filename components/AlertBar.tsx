"use client"

import { useState, useCallback, useRef, useEffect, useLayoutEffect } from 'react'
import { createPortal } from 'react-dom'
import { useStore } from '@/store/useStore'
import { formatClock } from '@/lib/formatTime'
import { PriceAlertInput } from './PriceAlertInput'
import { isTradeableSymbol } from '@/lib/reportSymbol'
import { clsx } from 'clsx'
import type { Alert } from '@/types'
import { PopOutButton } from './PopOutButton'
import { AudioControls } from './AudioControls'
import { fireAhk } from '@/lib/ahk'
import { isRealSymbol } from '@/lib/popupBridge'
import { copyToClipboard } from '@/lib/clipboard'
import { clipboardTextForAlert, popupTitleForAlert } from '@/lib/alertClipboard'
import { formatAlertText } from '@/lib/formatAlertText'
import { alertDisplayColor } from '@/lib/alertTypeColor'
import { openInViewer } from '@/lib/linkViewer'
import { isHaltMessage } from '@/lib/audioRules'
import { isHaltMuted, withHaltMuted } from '@/lib/haltMute'

// Treat as a real ticker for the purposes of AHK / Add-to-Watchlist / Flag.
// RSS/YT/SUB/MAIL/NEWS rows carry these placeholders so the action would
// pollute watchlists or fire AHK on garbage.
// Moved to lib/popupBridge so the popup bridge rejects exactly the same rows
// this does — a flag or watchlist add arriving from an embedded page must not
// be able to land on a source tag that the timeline itself refuses.


interface ContextMenuState {
  visible: boolean
  x: number
  y: number
  alert: Alert | null
}

interface AlertBarProps {
  isPopout?: boolean
}

export function AlertBar({ isPopout = false }: AlertBarProps) {
  const {
    alerts,
    config,
    clearAlerts,
    hiddenAlertIds,
    hideAlert,
    removeAlert,
    flaggedSymbols,
    toggleFlag,
    watchlists,
    addSymbolToWatchlist,
    setSelectedSymbol,
    setActiveTab,
    activePane,
    setActivePane,
    setPriceAlertFromTimeline,
    standaloneAlerts,
    triggeredPriceAlerts,
    isBootstrapping,
    updateConfig,
  } = useStore()

  const containerRef = useRef<HTMLDivElement>(null)
  const isActive = activePane === 'alertbar'
  // Track the selected timeline row by its stable alert id, NOT its index.
  // New alerts prepend to the top, so an index-based selection would drift up
  // one row on every incoming alert (Justin: the highlighted row moves, and DEL
  // hits the row above if an alert lands at the same moment). Tracking by id
  // keeps the selection glued to the same alert regardless of list shifts.
  // Transient 'added SYM to <list>' confirmation for the price-alert boxes.
  const [addedNotice, setAddedNotice] = useState<{ symbol: string; watchlist: string } | null>(null)
  const [selectedAlertId, setSelectedAlertId] = useState<string | null>(null)

  const [contextMenu, setContextMenu] = useState<ContextMenuState>({
    visible: false,
    x: 0,
    y: 0,
    alert: null,
  })
  // Clamped display position, kept SEPARATE from contextMenu.x/y (the raw cursor
  // anchor). The clamp effect depends on the raw anchor and writes menuPos, so it
  // can't re-trigger itself — writing back into contextMenu.x/y instead looped
  // forever under the live timeline re-render ("Maximum update depth exceeded").
  const [menuPos, setMenuPos] = useState<{ x: number; y: number }>({ x: 0, y: 0 })

  const contextMenuRef = useRef<HTMLDivElement>(null)

  // Filter out hidden alerts
  // Halts for a stock muted today are hidden, including ones that arrived
  // before the mute (WFF's 30 earlier halts shouldn't stay on screen either).
  const visibleAlerts = alerts
    .filter(a => !hiddenAlertIds.has(a.id) && !isHaltMuted(a, config.mutedHalts))
    .slice(0, 100)

  // Close context menu when clicking outside
  useEffect(() => {
    const handleClickOutside = (e: MouseEvent) => {
      if (contextMenuRef.current && !contextMenuRef.current.contains(e.target as Node)) {
        setContextMenu(prev => ({ ...prev, visible: false }))
      }
    }
    document.addEventListener('mousedown', handleClickOutside)
    return () => document.removeEventListener('mousedown', handleClickOutside)
  }, [])

  // Handle click to set focus
  useEffect(() => {
    const handleDocumentClick = (e: MouseEvent) => {
      if (containerRef.current?.contains(e.target as Node)) {
        setActivePane('alertbar')
      }
    }
    document.addEventListener('mousedown', handleDocumentClick)
    return () => document.removeEventListener('mousedown', handleDocumentClick)
  }, [setActivePane])

  const handleContextMenu = useCallback((e: React.MouseEvent, alert: Alert) => {
    e.preventDefault()
    // Open at the cursor; the real clamp happens in useLayoutEffect below once
    // we can measure the rendered menu. (The old fixed 200x340 estimate guessed
    // wrong for long watchlist lists and still let the bottom run off-screen.)
    setContextMenu({ visible: true, x: e.clientX, y: e.clientY, alert })
    setMenuPos({ x: e.clientX, y: e.clientY })  // start at cursor; clamp refines
  }, [])

  // Measure-and-clamp the menu into the viewport after it renders, with a
  // scrollable max-height. Depends on the RAW anchor (contextMenu.x/y, stable
  // once the menu is open) and writes menuPos (display) → runs once, never loops.
  useLayoutEffect(() => {
    if (!contextMenu.visible || !contextMenuRef.current) return
    const rect = contextMenuRef.current.getBoundingClientRect()
    const pad = 8
    let x = contextMenu.x
    let y = contextMenu.y
    if (x + rect.width + pad > window.innerWidth) x = Math.max(pad, window.innerWidth - rect.width - pad)
    if (y + rect.height + pad > window.innerHeight) y = Math.max(pad, window.innerHeight - rect.height - pad)
    setMenuPos({ x, y })
  }, [contextMenu.visible, contextMenu.x, contextMenu.y])

  const handleCopyText = useCallback((alert: Alert) => {
    const text = `${alert.symbol}: ${(alert.message || '').replace(/^Catalyst PR\s*/i, '')}`
    copyToClipboard(text)
    setContextMenu(prev => ({ ...prev, visible: false }))
  }, [])

  const handleAlertClick = useCallback((alert: Alert) => {
    // Copy text to clipboard
    const text = `${alert.symbol}: ${(alert.message || '').replace(/^Catalyst PR\s*/i, '')}`
    copyToClipboard(text)

    // Fire AHK companion script if enabled (skip for synthetic symbols like RSS/MAIL/N/A)
    if (config.ahkEnabled && config.ahkUrl && isRealSymbol(alert.symbol)) {
      fireAhk(alert.symbol, config.ahkUrl)
    }

    // Always update the selected symbol (powers data ribbon on whichever tab
    // the user is on). Only switch tabs if they're not already on a tab that
    // shows symbol context — Alerts (1) and Watchlist (2) both do.
    setSelectedSymbol(alert.symbol)
    const currentTab = useStore.getState().activeTab
    if (currentTab !== 1 && currentTab !== 2) {
      setActiveTab(2) // Watchlist tab is the safe fallback for other contexts
    }
  }, [setSelectedSymbol, setActiveTab, config.ahkEnabled, config.ahkUrl])

  // Handle clicking on alert message - opens URL for filings/PRs, and (per
  // Justin) also fires AHK with the tagged symbol so the user's charts update
  // alongside the PR opening. Skipped for synthetic RSS/YT/SUB/MAIL/N/A rows.
  const handleAlertMessageClick = useCallback((e: React.MouseEvent, alert: Alert) => {
    e.stopPropagation()

    // Copy to clipboard. SEC filings copy their URL instead of the title —
    // see lib/alertClipboard.
    copyToClipboard(clipboardTextForAlert(alert))

    // Update selected symbol + fire AHK (skip pseudo-symbols)
    if (isRealSymbol(alert.symbol)) {
      setSelectedSymbol(alert.symbol)
      if (config.ahkEnabled && config.ahkUrl) {
        fireAhk(alert.symbol, config.ahkUrl)
      }
    }

    // Open URL if present (filings, PRs, Substack, YouTube, Airtable reports).
    // In the popup rather than a new browser window, per Justin's touch-up
    // note — the clipboard copy above is the behaviour he asked us to keep
    // while making this change.
    if (alert.url) {
      openInViewer(alert.url, popupTitleForAlert(alert))
    }
  }, [config.ahkEnabled, config.ahkUrl, setSelectedSymbol])

  const handleAddToWatchlist = useCallback((alert: Alert, watchlistId: string) => {
    addSymbolToWatchlist(watchlistId, {
      symbol: alert.symbol,
      upperAlert: null,
      lowerAlert: null,
      notes: '',
    })
    setContextMenu(prev => ({ ...prev, visible: false }))
  }, [addSymbolToWatchlist])

  // Keyboard navigation - only when this pane is active
  useEffect(() => {
    if (!isActive) return

    const handleKeyDown = (e: KeyboardEvent) => {
      if (visibleAlerts.length === 0) return

      // Don't intercept keys when user is typing in an input/textarea/select
      const tag = (e.target as HTMLElement)?.tagName
      const isEditable = tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT'
        || (e.target as HTMLElement)?.isContentEditable
      if (isEditable) return

      // Resolve the current selection to a live index each keypress (the list
      // may have shifted since last press as new alerts arrived). -1 = nothing
      // selected yet.
      const curIndex = selectedAlertId
        ? visibleAlerts.findIndex(a => a.id === selectedAlertId)
        : -1

      const selectRow = (i: number) => {
        const a = visibleAlerts[i]
        if (!a) return
        setSelectedAlertId(a.id)
        // Follow the selection with the data ribbon (parity with flagged list /
        // watchlist arrow-nav — Justin wants the ribbon to update on the timeline too).
        setSelectedSymbol(a.symbol)
      }

      if (e.key === 'ArrowDown') {
        e.preventDefault()
        selectRow(curIndex < visibleAlerts.length - 1 ? curIndex + 1 : 0)
      } else if (e.key === 'ArrowUp') {
        e.preventDefault()
        selectRow(curIndex > 0 ? curIndex - 1 : visibleAlerts.length - 1)
      } else if (e.key === ' ' && curIndex >= 0) {
        // Space → fire AHK + copy symbol to clipboard. Used to also toggle
        // the flag (paired with AHK) but Justin asked to disable that —
        // pressing space from the alerts timeline shouldn't surprise-flag
        // a symbol just to fire an AHK script.
        e.preventDefault()
        const alert = visibleAlerts[curIndex]
        if (alert) {
          copyToClipboard(alert.symbol)
          if (config.ahkEnabled && config.ahkUrl && isRealSymbol(alert.symbol)) {
            fireAhk(alert.symbol, config.ahkUrl)
          }
        }
      } else if (e.key === 'Enter' && curIndex >= 0) {
        // Enter to select and go to watchlist
        e.preventDefault()
        const alert = visibleAlerts[curIndex]
        if (alert) handleAlertClick(alert)
      } else if ((e.key === 'Delete' || e.key === 'Backspace') && curIndex >= 0) {
        // Delete/Backspace removes the SELECTED alert (by id), then advances the
        // selection to the row that was just below it so repeated DEL keeps
        // deleting down the list. Deleting by id (not index) means a new alert
        // landing at the same instant can't cause us to delete the wrong row.
        e.preventDefault()
        const alert = visibleAlerts[curIndex]
        if (alert) {
          const nextSel = visibleAlerts[curIndex + 1] || visibleAlerts[curIndex - 1] || null
          setSelectedAlertId(nextSel ? nextSel.id : null)
          // Follow the new row with the data ribbon too (Justin: after DEL he hits
          // spacebar to fire AHK on the next alert, but the ribbon wasn't updating
          // to the new symbol). Mirrors arrow-key nav.
          if (nextSel) setSelectedSymbol(nextSel.symbol)
          removeAlert(alert.id)
        }
      }
    }

    window.addEventListener('keydown', handleKeyDown)
    return () => window.removeEventListener('keydown', handleKeyDown)
  }, [isActive, visibleAlerts, selectedAlertId, toggleFlag, removeAlert, handleAlertClick])

  // Shared with the ribbon panes — see lib/formatTime for why the locale and
  // hourCycle are both pinned.
  const formatTime = (date: Date) => formatClock(date)

  // For inline price-alert inputs on price-type timeline rows. Finds the
  // first watchlist entry for the symbol in saved Settings order so the
  // input reflects + edits that list's thresholds. Lets Justin reset alerts
  // without hunting down the right watchlist.
  const orderedWatchlistsForLookup = (() => {
    const order = config.watchlistOrder
    if (!order || order.length === 0) return watchlists
    const byId = new Map(watchlists.map((w) => [w.id, w]))
    const out: typeof watchlists = []
    for (const id of order) {
      const w = byId.get(id)
      if (w) { out.push(w); byId.delete(id) }
    }
    Array.from(byId.values()).forEach((w) => out.push(w))
    return out
  })()
  const findEntry = (symbol: string) => {
    for (const wl of orderedWatchlistsForLookup) {
      const entry = wl.symbols.find((s) => s.symbol === symbol)
      if (entry) return { wl, entry }
    }
    return null
  }
  const updateAlertOnTimeline = (symbol: string, field: 'upperAlert' | 'lowerAlert', value: number | null) => {
    // Writes to every watchlist holding this symbol, not just the first one
    // found. If the symbol is tracked nowhere — the common case now that these
    // boxes appear on scanner hits and PRs — the store adds it to the selected
    // watchlist, because a price alert that lives on no watchlist entry is
    // never evaluated by usePriceAlerts and would silently never fire.
    const addedTo = setPriceAlertFromTimeline(symbol, field, value)
    if (addedTo && value != null) {
      // Never add a symbol to someone's watchlist without telling them. Justin
      // has had a list quietly grow to 50 duplicate rows before.
      setAddedNotice({ symbol, watchlist: addedTo })
      window.setTimeout(() => setAddedNotice(null), 4000)
    }
  }

  // Docked, the bar takes the share of the main window set in Settings. Popped
  // out it is the whole window; the 25% default left a 400px pop-out showing a
  // row and a half with the rest blank.
  const barHeight = isPopout ? '100%' : `${config.alertBarHeightPercent ?? 25}%`

  // During the first ~8 sec after app start, suppress the timeline render
  // so the user doesn't watch the SignalR + Airtable + TX backfill flood
  // scroll past. Justin: "instead of showing a million messages scrolling
  // on the screen, just show 'Loading Alerts' blank while backfilling".
  if (isBootstrapping) {
    return (
      <div
        ref={containerRef}
        className={clsx(
          'glass-panel rounded-lg px-4 py-2 text-sm flex items-center justify-center transition-all duration-200',
          isActive ? 'pane-active' : 'pane-inactive'
        )}
        style={{ height: barHeight, flexShrink: 0, color: 'var(--text-muted)' }}
      >
        <span className="italic">Loading alerts…</span>
      </div>
    )
  }

  if (visibleAlerts.length === 0) {
    return (
      <div
        ref={containerRef}
        className={clsx(
          'glass-panel rounded-lg px-4 py-2 text-sm transition-all duration-200',
          isActive ? 'pane-active' : 'pane-inactive'
        )}
        style={{ height: barHeight, flexShrink: 0, color: 'var(--text-muted)' }}
      >
        <div className="flex items-start justify-between gap-2">
          <span>No alerts yet. Alerts will appear here in real-time.</span>
          <AudioControls />
        </div>
      </div>
    )
  }

  return (
    <div
      ref={containerRef}
      className={clsx(
        'glass-panel rounded-lg flex flex-col transition-all duration-200',
        isActive ? 'pane-active' : 'pane-inactive'
      )}
      style={{ height: barHeight, flexShrink: 0 }}
    >
      {/* Header */}
      <div className="flex items-center justify-between px-4 py-1 glass-header rounded-t-lg flex-shrink-0">
        <span className="text-xs text-gray-400">
          {visibleAlerts.length} alert{visibleAlerts.length !== 1 ? 's' : ''}
          {hiddenAlertIds.size > 0 && ` (${hiddenAlertIds.size} hidden)`}
          {/* Setting a price alert on an untracked symbol has to put it on a
              watchlist for usePriceAlerts to ever evaluate it. Say so rather
              than growing someone's list behind their back. */}
          {addedNotice && (
            <span className="ml-3" style={{ color: 'var(--accent-primary)' }}>
              Added {addedNotice.symbol} to {addedNotice.watchlist}
            </span>
          )}
        </span>
        <div className="flex items-center gap-2">
          <AudioControls />
          <button
            onClick={clearAlerts}
            className="text-xs text-gray-500 hover:text-gray-300"
          >
            Clear all
          </button>
          {!isPopout && (
            <PopOutButton route="/pop/alertbar" title="Alert Bar" width={900} height={400} />
          )}
        </div>
      </div>

      {/* Table */}
      <div className="flex-1 overflow-auto">
        <table className="w-full text-sm alert-bar-table">
          <thead className="sticky top-0 bg-gray-800 text-xs text-gray-400">
            <tr>
              <th className="w-8 px-2 py-1 text-center">Flag</th>
              <th className="w-20 px-2 py-1 text-left">Time</th>
              <th className="w-20 px-2 py-1 text-left">Symbol</th>
              {/* Delete button column moved here so it sits between Symbol
                  and Alert — Justin's mouse hangs on this side; clicking
                  the message body fires AHK so the X needs to be off the
                  message itself. */}
              <th className="w-8 px-2 py-1"></th>
              <th className="px-2 py-1 text-left">Alert</th>
            </tr>
          </thead>
          <tbody>
            {visibleAlerts.map((alert, index) => {
              const isFlagged = flaggedSymbols.has(alert.symbol)
              const isSelected = isActive && alert.id === selectedAlertId
              return (
                <tr
                  key={alert.id}
                  className={clsx(
                    'hover:bg-gray-700/50 cursor-pointer border-b border-gray-800',
                    isSelected && 'bg-blue-900/50'
                  )}
                  onContextMenu={(e) => handleContextMenu(e, alert)}
                  onClick={() => {
                    setSelectedAlertId(alert.id)
                    handleAlertClick(alert)
                  }}
                >
                  <td className="px-2 py-1 text-center">
                    <button
                      onClick={(e) => {
                        e.stopPropagation()
                        toggleFlag(alert.symbol)
                      }}
                      className={clsx(
                        'text-sm',
                        isFlagged ? 'text-yellow-400' : 'text-gray-600'
                      )}
                    >
                      {isFlagged ? '⚑' : '⚐'}
                    </button>
                  </td>
                  <td className="px-2 py-1 text-gray-400 font-mono text-xs">
                    {formatTime(alert.timestamp)}
                  </td>
                  <td className="px-2 py-1 font-mono font-semibold" style={{ color: alertDisplayColor(alert) }}>
                    {alert.symbol}
                  </td>
                  <td className="px-2 py-1">
                    <button
                      onClick={(e) => {
                        e.stopPropagation()
                        removeAlert(alert.id)
                      }}
                      className="text-red-400 hover:text-red-300 text-sm"
                      title="Delete alert"
                    >
                      ✕
                    </button>
                    {isHaltMessage(alert.message) && alert.symbol && (
                      <button
                        onClick={(e) => {
                          e.stopPropagation()
                          updateConfig({ mutedHalts: withHaltMuted(useStore.getState().config.mutedHalts, alert.symbol) })
                        }}
                        className="ml-1 text-sm opacity-60 hover:opacity-100"
                        title={`Mute ${alert.symbol} halts for the rest of today (undo in the ▾ sound menu)`}
                        aria-label={`Mute ${alert.symbol} halts for the rest of today`}
                      >
                        🔕
                      </button>
                    )}
                  </td>
                  <td
                    className="px-2 py-1 max-w-md"
                    /* Override .alert-bar-table td { white-space: nowrap } for the
                       message cell only, so long PR / trade-exchange messages wrap
                       to a 2nd line instead of being cut off (Justin's request).
                       Inline style beats the stylesheet rule; Time/Symbol columns
                       stay single-line. The 26px row height is a min, so the row
                       grows to fit the wrapped text. */
                    style={{ whiteSpace: 'normal', wordBreak: 'break-word' }}
                  >
                    <span
                      className={clsx(
                        'break-words',
                        alert.url && 'underline cursor-pointer hover:opacity-80'
                      )}
                      style={{ color: alertDisplayColor(alert), fontWeight: 600 }}
                      onClick={(e) => alert.url && handleAlertMessageClick(e, alert)}
                      title={alert.url ? 'Click to open URL and copy' : undefined}
                    >
                      {formatAlertText(alert.message)}
                    </span>
                    {/* Justin (9/23): these boxes should appear on EVERY timeline row
                        with a symbol, not only on price alerts — a scanner hit or a
                        PR is exactly when you want to set a level fast. Substack and
                        YouTube rows are excluded because their placeholder symbols
                        (SUB / YT / NEWS) are not companies; a Substack row titled
                        "MSS: China" has already resolved to MSS and does qualify. */}
                    {isTradeableSymbol(alert.symbol) && (() => {
                      // May be untracked — setPriceAlertFromTimeline handles that and
                      // reports which watchlist it had to add the symbol to.
                      const hit = findEntry(alert.symbol)
                      // Fall back to the standalone store for a symbol on no watchlist —
                      // otherwise a flagged-only alert would be saved but show blank.
                      const solo = standaloneAlerts[alert.symbol]
                      const upper = hit?.entry.upperAlert ?? solo?.upperAlert ?? null
                      const lower = hit?.entry.lowerAlert ?? solo?.lowerAlert ?? null
                      return (
                        <span className="inline-flex items-center gap-1 ml-2 align-middle" onClick={(e) => e.stopPropagation()}>
                          <span className="text-[10px]" style={{ color: 'var(--text-muted)' }}>Upper</span>
                          <PriceAlertInput
                            value={upper}
                            onCommit={(n) => updateAlertOnTimeline(alert.symbol, 'upperAlert', n)}
                            triggered={upper != null && triggeredPriceAlerts.has(`upper-${alert.symbol}-${upper}`)}
                          />
                          <span className="text-[10px]" style={{ color: 'var(--text-muted)' }}>Lower</span>
                          <PriceAlertInput
                            value={lower}
                            onCommit={(n) => updateAlertOnTimeline(alert.symbol, 'lowerAlert', n)}
                            triggered={lower != null && triggeredPriceAlerts.has(`lower-${alert.symbol}-${lower}`)}
                          />
                        </span>
                      )
                    })()}
                  </td>
                </tr>
              )
            })}
          </tbody>
        </table>
      </div>

      {/* Context Menu */}
      {contextMenu.visible && contextMenu.alert && (() => {
        const ca = contextMenu.alert
        const showSymbolActions = isRealSymbol(ca.symbol)
        // Portal to <body>: the AlertBar container is a .glass-panel with
        // backdrop-filter, which makes it the containing block for position:fixed
        // descendants — so a non-portaled fixed menu resolves its coords against
        // the panel, not the viewport, and lands off-screen (Justin's #4a). Portaling
        // escapes that so fixed + the clamp resolve against the viewport correctly.
        return createPortal((
        <div
          ref={contextMenuRef}
          className="fixed glass-panel rounded-lg shadow-2xl py-1 z-[1000] min-w-[160px] max-h-[80vh] overflow-y-auto"
          style={{ left: menuPos.x, top: menuPos.y }}
        >
          {showSymbolActions && (
            <button
              className="w-full text-left px-3 py-1.5 text-sm hover:bg-gray-700"
              onClick={() => {
                toggleFlag(ca.symbol)
                setContextMenu(prev => ({ ...prev, visible: false }))
              }}
            >
              {flaggedSymbols.has(ca.symbol) ? '⚑ Unflag Symbol' : '⚐ Flag Symbol'}
            </button>
          )}
          <button
            className="w-full text-left px-3 py-1.5 text-sm hover:bg-gray-700"
            onClick={() => handleCopyText(ca)}
          >
            📋 Copy Alert Text
          </button>
          {ca.url && (
            <>
              <button
                className="w-full text-left px-3 py-1.5 text-sm hover:bg-gray-700"
                onClick={() => {
                  openInViewer(ca.url!, popupTitleForAlert(ca))
                  setContextMenu(prev => ({ ...prev, visible: false }))
                }}
              >
                🔗 Open URL
              </button>
              <button
                className="w-full text-left px-3 py-1.5 text-sm hover:bg-gray-700"
                onClick={() => {
                  copyToClipboard(ca.url!)
                  setContextMenu(prev => ({ ...prev, visible: false }))
                }}
              >
                📎 Copy URL
              </button>
            </>
          )}
          <button
            className="w-full text-left px-3 py-1.5 text-sm hover:bg-gray-700"
            onClick={() => {
              hideAlert(ca.id)
              setContextMenu(prev => ({ ...prev, visible: false }))
            }}
          >
            👁 Hide Alert
          </button>
          {showSymbolActions && (
            <>
              <div className="border-t border-gray-600 my-1" />
              <div className="px-3 py-1 text-xs text-gray-500">Add to Watchlist:</div>
              {/* Saved Settings order, not raw store order. Every other
                  watchlist picker already sorts this way — Watchlist.tsx,
                  SymbolContextMenu.tsx, WatchlistChips.tsx, SettingsPage.tsx —
                  and commit 3870e1b fixed exactly this in the OTHER right-click
                  menu, noting "Justin picked entries by visual position and the
                  symbol landed on the wrong list." This menu was missed. */}
              {orderedWatchlistsForLookup.map((wl) => (
                <button
                  key={wl.id}
                  className="w-full text-left px-3 py-1.5 text-sm hover:bg-gray-700 pl-6"
                  onClick={() => handleAddToWatchlist(ca, wl.id)}
                >
                  {wl.name}
                </button>
              ))}
            </>
          )}
          <div className="border-t border-gray-600 my-1" />
          <button
            className="w-full text-left px-3 py-1.5 text-sm hover:bg-gray-700 text-red-400"
            onClick={() => {
              removeAlert(ca.id)
              setContextMenu(prev => ({ ...prev, visible: false }))
            }}
          >
            🗑 Delete Alert
          </button>
        </div>
      ), document.body)})()}
    </div>
  )
}
