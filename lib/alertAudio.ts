// Alert audio — the player.
//
// Justin ("Audio Notifications"): start from scratch. When an alert hits the
// main timeline, its sound plays no matter which TC tab is open. WHICH sound
// comes from the rules (lib/audioRules, synced from his Airtable view); this
// file decides WHETHER it plays now, and plays it.
//
//   if (addAlert(alert)) announceAlert(alert)   // every ingest path
//
// An alert is silent when: the global audio switch is off, its category is
// switched off, audio is paused (timeline header button), it is older than 5
// minutes (a replay or late backfill — the legacy app's rule for PRs), or this
// is a pop-out window (the main window behind it speaks).
//
// Sounds play one at a time. During the 7:00–9:00 press-release dumps alerts
// can arrive dozens per second, so the queue is short and anything that has
// waited longer than 10 seconds is dropped rather than played late.

import { isPopoutWindow } from '@/lib/popout'
import { resolveAudio, type AudioCategory, type AudioStep } from '@/lib/audioRules'
import { useStore } from '@/store/useStore'
import type { Alert } from '@/types'

export const STALE_ALERT_MS = 5 * 60 * 1000
export const MAX_QUEUE = 3
export const MAX_WAIT_MS = 10_000

// ── Browser audio unlock ─────────────────────────────────────────────────────
// Browsers block audio (and speech) until the user has clicked or typed on the
// page. After a reload TC would be silent until then, so the timeline header
// shows "Click to enable sound" while this is false.

let audioCtx: AudioContext | null = null
let unlocked = false
const unlockListeners = new Set<(v: boolean) => void>()

function getAudioContext(): AudioContext | null {
  if (typeof window === 'undefined') return null
  const Ctor = (globalThis as any).AudioContext || (globalThis as any).webkitAudioContext
  if (!Ctor) return null
  if (!audioCtx || audioCtx.state === 'closed') audioCtx = new Ctor()
  return audioCtx
}

function setUnlocked(v: boolean) {
  if (unlocked === v) return
  unlocked = v
  unlockListeners.forEach(fn => fn(v))
}

export function isAudioUnlocked(): boolean {
  if (unlocked) return true
  const ua = typeof navigator !== 'undefined' ? (navigator as any).userActivation : undefined
  if (ua?.hasBeenActive) setUnlocked(true)
  return unlocked
}

export function onAudioUnlockChange(fn: (v: boolean) => void): () => void {
  unlockListeners.add(fn)
  return () => { unlockListeners.delete(fn) }
}

/** Resume audio on the first user gesture. Safe to call more than once. */
export function installAudioUnlock() {
  if (typeof window === 'undefined') return
  if (isAudioUnlocked()) return
  const unlock = () => {
    const ctx = getAudioContext()
    ctx?.resume?.().catch(() => {})
    setUnlocked(true)
    window.removeEventListener('pointerdown', unlock, true)
    window.removeEventListener('keydown', unlock, true)
  }
  window.addEventListener('pointerdown', unlock, true)
  window.addEventListener('keydown', unlock, true)
}

// ── Gate ─────────────────────────────────────────────────────────────────────

export type SilenceReason = 'popout' | 'audio-off' | 'paused' | 'category-off' | 'stale' | 'no-rule'

function alertTime(alert: Alert): number {
  const t = alert.timestamp instanceof Date ? alert.timestamp.getTime() : new Date(alert.timestamp as any).getTime()
  return isNaN(t) ? Date.now() : t
}

/**
 * What an alert should play right now, or why it stays silent. Exported so the
 * tests (and a future "why didn't that beep?" diagnostic) can ask directly.
 */
export function planAlertAudio(alert: Alert, opts: { price?: number } = {}, now = Date.now()):
  { steps: AudioStep[]; category: AudioCategory | null } | { silent: SilenceReason } {
  if (isPopoutWindow()) return { silent: 'popout' }
  const s = useStore.getState()
  const cfg = s.config
  if (!cfg.audioEnabled) return { silent: 'audio-off' }
  if (cfg.audioPausedUntil && cfg.audioPausedUntil > now) return { silent: 'paused' }
  if (now - alertTime(alert) > STALE_ALERT_MS) return { silent: 'stale' }

  const plan = resolveAudio(alert, s.audioRules.rules, opts)
  if (!plan) return { silent: 'no-rule' }
  if (plan.category && cfg.audioCategories?.[plan.category] === false) return { silent: 'category-off' }
  return { steps: plan.steps, category: plan.category }
}

/**
 * Play an alert's sound, if it should make one. Call only when addAlert
 * returned true (the alert is on the timeline). `opts.price` is the level for a
 * price alert, read after the symbol.
 */
export function announceAlert(alert: Alert, opts: { price?: number } = {}) {
  const plan = planAlertAudio(alert, opts)
  if ('silent' in plan) return
  enqueue(plan.steps)
}

// ── Queue ────────────────────────────────────────────────────────────────────

interface QueueItem { steps: AudioStep[]; enqueuedAt: number }
const queue: QueueItem[] = []
let playing = false
let droppedSinceLog = 0

function enqueue(steps: AudioStep[]) {
  if (queue.length >= MAX_QUEUE) {
    droppedSinceLog++
    return
  }
  queue.push({ steps, enqueuedAt: Date.now() })
  if (!playing) void drain()
}

async function drain() {
  playing = true
  try {
    while (queue.length) {
      const item = queue.shift()!
      if (Date.now() - item.enqueuedAt > MAX_WAIT_MS) { droppedSinceLog++; continue }
      // Paused or switched off while it waited.
      const cfg = useStore.getState().config
      if (!cfg.audioEnabled || (cfg.audioPausedUntil && cfg.audioPausedUntil > Date.now())) { queue.length = 0; break }
      for (const step of item.steps) {
        try {
          if (step.kind === 'speak') await speak(step.text)
          else await playClip(step.url)
        } catch (e) {
          console.warn('[alertAudio] step failed', step, e)
        }
      }
    }
  } finally {
    playing = false
    if (droppedSinceLog) {
      console.log(`[alertAudio] burst: skipped ${droppedSinceLog} sound(s)`)
      droppedSinceLog = 0
    }
  }
}

/** Test hook: clear the queue between tests. */
export function _resetAudioQueue() {
  queue.length = 0
  playing = false
  droppedSinceLog = 0
}
export function _queueLength() { return queue.length }

// ── Speech ───────────────────────────────────────────────────────────────────

function pickVoice(): SpeechSynthesisVoice | undefined {
  const voices = speechSynthesis.getVoices()
  return voices.find(v => /samantha|victoria|karen|female/i.test(v.name)) || voices.find(v => v.lang?.startsWith('en'))
}

function speak(text: string): Promise<void> {
  return new Promise(resolve => {
    if (typeof window === 'undefined' || !('speechSynthesis' in window)) return resolve()
    const u = new SpeechSynthesisUtterance(text)
    const voice = pickVoice()
    if (voice) u.voice = voice
    u.rate = 1.1
    u.volume = 0.9
    // onend doesn't always fire (Chrome drops it on some voices): cap the wait.
    const timer = setTimeout(resolve, 4000 + text.length * 80)
    u.onend = u.onerror = () => { clearTimeout(timer); resolve() }
    speechSynthesis.speak(u)
  })
}

// ── Clips ────────────────────────────────────────────────────────────────────

const bufferCache = new Map<string, Promise<AudioBuffer>>()

/** Fetch + decode ahead of time so the first alert of a kind plays instantly. */
export function preloadClip(url: string) {
  if (url.startsWith('builtin:')) return
  const ctx = getAudioContext()
  if (!ctx || bufferCache.has(url)) return
  const p = fetch(url)
    .then(r => { if (!r.ok) throw new Error(`HTTP ${r.status}`); return r.arrayBuffer() })
    .then(b => ctx.decodeAudioData(b))
  p.catch(() => bufferCache.delete(url)) // retry on the next preload / play
  bufferCache.set(url, p)
}

async function playClip(url: string): Promise<void> {
  const ctx = getAudioContext()
  if (!ctx) return
  if (ctx.state === 'suspended') await ctx.resume().catch(() => {})
  if (url.startsWith('builtin:')) return playBuiltin(ctx, url.slice('builtin:'.length))
  preloadClip(url)
  const buffer = await bufferCache.get(url)!
  await new Promise<void>(resolve => {
    const src = ctx.createBufferSource()
    src.buffer = buffer
    src.connect(ctx.destination)
    src.onended = () => resolve()
    src.start()
    setTimeout(resolve, buffer.duration * 1000 + 500)
  })
}

// Placeholder tones for the built-in rules, until Justin's .wav files come
// through the Airtable sync. Each is a short, distinct note pattern.
const BUILTIN_PATTERNS: Record<string, [number, number][]> = {
  scanner: [[880, 90], [1320, 140]],
  offering: [[660, 120], [440, 220]],
  pp: [[523, 110], [659, 110], [523, 160]],
  shelf: [[392, 160], [392, 160]],
  halt: [[1046, 100], [0, 60], [1046, 100], [0, 60], [1046, 160]],
  price: [[587, 110], [784, 110], [988, 180]],
}

function playBuiltin(ctx: AudioContext, name: string): Promise<void> {
  const pattern = BUILTIN_PATTERNS[name] ?? [[800, 150]]
  let t = ctx.currentTime
  for (const [freq, ms] of pattern) {
    if (freq > 0) {
      const osc = ctx.createOscillator()
      const gain = ctx.createGain()
      osc.type = 'sine'
      osc.frequency.value = freq
      gain.gain.setValueAtTime(0.3, t)
      gain.gain.exponentialRampToValueAtTime(0.001, t + ms / 1000)
      osc.connect(gain)
      gain.connect(ctx.destination)
      osc.start(t)
      osc.stop(t + ms / 1000)
    }
    t += ms / 1000
  }
  const total = pattern.reduce((a, [, ms]) => a + ms, 0)
  return new Promise(resolve => setTimeout(resolve, total + 50))
}

/** Settings "Test" button: play a category's sound as if an alert arrived. */
export function testAudio(steps: AudioStep[]) {
  enqueue(steps)
}
