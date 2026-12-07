import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'

/**
 * The audio file route is public. It must only ever serve audio, with a type
 * TC chooses, and made-up file ids must not be able to hammer Airtable.
 */

describe('audioTypeOf — only audio is served', () => {
  it('accepts audio types and maps wav aliases', async () => {
    const { audioTypeOf } = await import('@/lib/airtableAudioServer')
    expect(audioTypeOf({ id: 'a', url: 'u', type: 'audio/x-wav' })).toBe('audio/wav')
    expect(audioTypeOf({ id: 'a', url: 'u', type: 'audio/mpeg' })).toBe('audio/mpeg')
    expect(audioTypeOf({ id: 'a', url: 'u', filename: 'halt.WAV' })).toBe('audio/wav')
  })
  it('refuses HTML, SVG and anything unknown', async () => {
    const { audioTypeOf } = await import('@/lib/airtableAudioServer')
    expect(audioTypeOf({ id: 'a', url: 'u', type: 'text/html', filename: 'x.html' })).toBeNull()
    expect(audioTypeOf({ id: 'a', url: 'u', type: 'image/svg+xml', filename: 'x.svg' })).toBeNull()
    expect(audioTypeOf({ id: 'a', url: 'u', filename: 'noext' })).toBeNull()
  })
})

describe('forced refreshes are throttled', () => {
  let calls = 0
  beforeEach(() => {
    vi.resetModules()
    calls = 0
    process.env.AIRTABLE_AUDIO_TOKEN = 'test'
    vi.stubGlobal('fetch', vi.fn(async () => {
      calls++
      return new Response(JSON.stringify({ records: [] }), { status: 200 })
    }))
  })
  afterEach(() => {
    vi.unstubAllGlobals()
    delete process.env.AIRTABLE_AUDIO_TOKEN
  })

  it('many forced refreshes in a minute read Airtable once', async () => {
    const { getAudioRecords } = await import('@/lib/airtableAudioServer')
    await getAudioRecords()            // first load
    expect(calls).toBe(1)
    for (let i = 0; i < 20; i++) await getAudioRecords(true)
    expect(calls).toBe(2)              // one forced refresh, the rest served from cache
  })
})
