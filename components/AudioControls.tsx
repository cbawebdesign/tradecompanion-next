"use client"

// Audio controls on the alert timeline's header bar (Justin, "Audio
// Notifications"): a global on/off, per-category switches, and a Pause button
// for when a trader is overwhelmed. Also the one-time "click to enable sound"
// prompt — browsers keep a freshly loaded page silent until it is clicked.

import { useEffect, useRef, useState } from 'react'
import { useStore } from '@/store/useStore'
import { mutedHaltSymbols, withHaltUnmuted } from '@/lib/haltMute'
import { AUDIO_CATEGORIES, resolveAudio, type AudioCategory, type TcAudioType } from '@/lib/audioRules'
import { installAudioUnlock, isAudioUnlocked, onAudioUnlockChange, testAudio } from '@/lib/alertAudio'

export const PAUSE_MS = 15 * 60 * 1000

function useNow(active: boolean, everyMs = 1000) {
  const [now, setNow] = useState(() => Date.now())
  useEffect(() => {
    if (!active) return
    const t = setInterval(() => setNow(Date.now()), everyMs)
    return () => clearInterval(t)
  }, [active, everyMs])
  return now
}

function useAudioUnlocked() {
  const [ok, setOk] = useState(true) // assume unlocked on the server render
  useEffect(() => {
    installAudioUnlock()
    setOk(isAudioUnlocked())
    return onAudioUnlockChange(setOk)
  }, [])
  return ok
}

function mmss(ms: number) {
  const s = Math.max(0, Math.ceil(ms / 1000))
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`
}

// A representative alert per category, for the Test buttons.
const SAMPLE: Record<TcAudioType, { type: string; symbol: string; message: string; price?: number }> = {
  'Press Release': { type: 'news', symbol: 'ABCD', message: 'ABCD announces pricing of public offering' },
  'Catalyst PR': { type: 'catalyst', symbol: 'ABCD', message: 'Catalyst PR' },
  'Filing': { type: 'filing', symbol: 'ABCD', message: 'S-3: Shelf registration' },
  'TC Price Alert': { type: 'price', symbol: 'ABCD', message: 'Price hit upper alert', price: 4.25 },
  'Webhook': { type: 'tradingview', symbol: 'ABCD', message: 'TradingView alert' },
  'Scanner': { type: 'scanner', symbol: 'ABCD', message: '▲ 40% intraday' },
  'Halts': { type: 'tradingview', symbol: 'ABCD', message: 'ABCD -- Halted Up -- 1st Halt -- $1,250,000 in volume' },
  'Trade Exchange': { type: 'trade_exchange', symbol: 'ABCD', message: 'Trade Exchange post' },
}

/** The seven on/off switches. Used in the header popover and in Settings. */
export function AudioCategoryList({ showTest = false }: { showTest?: boolean }) {
  const config = useStore((s) => s.config)
  const updateConfig = useStore((s) => s.updateConfig)
  const rules = useStore((s) => s.audioRules.rules)
  const cats = config.audioCategories ?? {}
  const set = (key: AudioCategory, on: boolean) =>
    updateConfig({ audioCategories: { ...cats, [key]: on } })

  return (
    <ul className="space-y-1">
      {AUDIO_CATEGORIES.map(({ key, label, tcType }) => {
        const on = cats[key] !== false
        const sample = SAMPLE[tcType]
        const plan = resolveAudio(sample, rules, { price: sample.price })
        // A category whose rule is NONE (or that has no rule yet) is silent
        // whatever the switch says — show that rather than look broken.
        const hasSound = rules.some(r => r.tcType === tcType && r.message.trim().toUpperCase() !== 'NONE')
        return (
          <li key={key} className="flex items-center gap-2 text-sm">
            <label className="flex items-center gap-2 flex-1 cursor-pointer">
              <input type="checkbox" checked={on} onChange={(e) => set(key, e.target.checked)} />
              <span style={{ color: 'var(--text-primary)' }}>{label}</span>
              {!hasSound && (
                <span className="text-[10px]" style={{ color: 'var(--text-muted)' }}>no sound set</span>
              )}
            </label>
            {showTest && plan && (
              <button
                type="button"
                className="text-[11px] px-1.5 rounded"
                style={{ color: 'var(--text-muted)', border: '1px solid var(--border-glass)' }}
                onClick={() => testAudio(plan.steps)}
                title="Play this category's sound"
              >
                Test
              </button>
            )}
          </li>
        )
      })}
    </ul>
  )
}

export function AudioControls() {
  const audioEnabled = useStore((s) => s.config.audioEnabled)
  const pausedUntil = useStore((s) => s.config.audioPausedUntil ?? null)
  const source = useStore((s) => s.audioRules.source)
  const updateConfig = useStore((s) => s.updateConfig)
  const unlocked = useAudioUnlocked()
  const [open, setOpen] = useState(false)
  const menuRef = useRef<HTMLDivElement>(null)

  const now = useNow(!!pausedUntil)
  const paused = !!pausedUntil && pausedUntil > now

  // Pause ran out: clear it so every window agrees it's over.
  useEffect(() => {
    if (pausedUntil && pausedUntil <= now) updateConfig({ audioPausedUntil: null })
  }, [pausedUntil, now, updateConfig])

  useEffect(() => {
    if (!open) return
    const close = (e: MouseEvent) => {
      if (menuRef.current && !menuRef.current.contains(e.target as Node)) setOpen(false)
    }
    document.addEventListener('mousedown', close)
    return () => document.removeEventListener('mousedown', close)
  }, [open])

  const btn = 'text-xs px-1.5 py-0.5 rounded transition-colors'

  return (
    <div className="relative flex items-center gap-1" ref={menuRef}>
      {audioEnabled && !unlocked && (
        <span
          className="text-[11px] px-1.5 py-0.5 rounded animate-pulse cursor-pointer"
          style={{ color: '#fbbf24', border: '1px solid rgba(251,191,36,.4)' }}
          title="Your browser keeps sound off until you click anywhere in TC"
        >
          Click to enable sound
        </span>
      )}

      {audioEnabled && (
        <button
          type="button"
          onClick={() => updateConfig({ audioPausedUntil: paused ? null : Date.now() + PAUSE_MS })}
          className={btn}
          style={paused
            ? { color: '#fbbf24', border: '1px solid rgba(251,191,36,.4)' }
            : { color: 'var(--text-muted)', border: '1px solid var(--border-glass)' }}
          title={paused ? 'Resume audio alerts now' : 'Pause all audio alerts for 15 minutes'}
        >
          {paused ? `Paused ${mmss(pausedUntil! - now)} · Resume` : '⏸ Pause'}
        </button>
      )}

      <button
        type="button"
        onClick={() => updateConfig({ audioEnabled: !audioEnabled })}
        className={btn}
        style={{ color: audioEnabled ? 'var(--accent-primary)' : 'var(--text-muted)' }}
        title={audioEnabled ? 'Audio alerts on — click to turn off' : 'Audio alerts off — click to turn on'}
        aria-label={audioEnabled ? 'Turn audio alerts off' : 'Turn audio alerts on'}
      >
        {audioEnabled ? '🔊' : '🔇'}
      </button>

      <button
        type="button"
        onClick={() => setOpen(o => !o)}
        className={btn}
        style={{ color: 'var(--text-muted)' }}
        title="Choose which alerts make sound"
        aria-expanded={open}
      >
        ▾
      </button>

      {open && (
        <div
          className="absolute right-0 top-full mt-1 z-50 glass-panel rounded-lg p-3 w-60 shadow-xl"
          style={{ background: 'var(--bg-secondary, #0b1220)' }}
        >
          <div className="text-xs font-semibold mb-2" style={{ color: 'var(--text-secondary)' }}>
            Audio alerts
          </div>
          <AudioCategoryList showTest />
          <MutedHaltsList />
          <div className="text-[10px] mt-2" style={{ color: 'var(--text-muted)' }}>
            {source === 'airtable' ? 'Sounds from the audio rules in Airtable.' : 'Default sounds (Airtable rules not connected yet).'}
          </div>
        </div>
      )}
    </div>
  )
}

/** Stocks whose halts are muted today (🔕 on a halt row), each with an undo. */
function MutedHaltsList() {
  const mutes = useStore((s) => s.config.mutedHalts)
  const updateConfig = useStore((s) => s.updateConfig)
  const symbols = mutedHaltSymbols(mutes)
  if (symbols.length === 0) return null
  return (
    <div className="mt-3 pt-2 border-t" style={{ borderColor: 'var(--border-color, #1f2937)' }}>
      <div className="text-xs font-semibold mb-1" style={{ color: 'var(--text-secondary)' }}>
        Halts muted today
      </div>
      <div className="flex flex-wrap gap-1">
        {symbols.map((sym) => (
          <button
            key={sym}
            type="button"
            onClick={() => updateConfig({ mutedHalts: withHaltUnmuted(useStore.getState().config.mutedHalts, sym) })}
            className="text-xs font-mono px-1.5 py-0.5 rounded border hover:opacity-80"
            style={{ borderColor: 'var(--border-color, #374151)', color: 'var(--text-primary)' }}
            title={`Unmute ${sym} halts`}
          >
            {sym} ✕
          </button>
        ))}
      </div>
      <div className="text-[10px] mt-1" style={{ color: 'var(--text-muted)' }}>Clears itself tomorrow.</div>
    </div>
  )
}
