"use client"

import { useEffect } from 'react'
import { useStore } from '@/store/useStore'
import { preloadClip } from '@/lib/alertAudio'
import type { AudioRuleSet } from '@/lib/audioRules'

// Keeps the audio-alert rules (lib/audioRules) current without a reload.
//
// Fetches /api/audio-rules at start-up and every 5 minutes. The server reads
// Justin's Airtable view at most every 15 minutes, so an edit there reaches
// every open TC within ~20 minutes. The last good copy is kept in localStorage:
// if the server can't be reached at start-up, TC still plays the sounds it had.

const LS_KEY = 'tc-audio-rules'
const REFRESH_MS = 5 * 60 * 1000

function isRuleSet(x: any): x is AudioRuleSet {
  return x && (x.source === 'airtable' || x.source === 'default') && Array.isArray(x.rules)
}

function apply(set: AudioRuleSet) {
  useStore.getState().setAudioRules(set)
  for (const r of set.rules) if (r.audioUrl) preloadClip(r.audioUrl)
}

export function useAudioRules() {
  useEffect(() => {
    try {
      const saved = JSON.parse(localStorage.getItem(LS_KEY) || 'null')
      if (isRuleSet(saved)) apply(saved)
    } catch { /* ignore a corrupt copy */ }

    let cancelled = false
    const load = async () => {
      try {
        const res = await fetch('/api/audio-rules', { cache: 'no-store' })
        if (!res.ok) return // keep what we have
        const body = await res.json()
        if (cancelled || !isRuleSet(body)) return
        const { source, rules, syncedAt } = body
        apply({ source, rules, syncedAt })
        localStorage.setItem(LS_KEY, JSON.stringify({ source, rules, syncedAt }))
      } catch { /* offline: keep what we have */ }
    }
    load()
    const t = setInterval(load, REFRESH_MS)
    return () => { cancelled = true; clearInterval(t) }
  }, [])
}
