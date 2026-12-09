import { describe, it, expect } from 'vitest'
import {
  DEFAULT_AUDIO_RULES,
  isHaltMessage,
  keywordMatches,
  priceWords,
  resolveAudio,
  rulesFromAirtable,
  spellSymbol,
  type AudioRule,
} from '@/lib/audioRules'

/**
 * Justin's audio rules (tc-audio-alerts-scope + "Audio Notifications"):
 * ALL / MOST / SOME / NONE per alert type, keyword records, longest keyword
 * wins, one sound per alert, unknown type = silent.
 */

const rule = (over: Partial<AudioRule> & Pick<AudioRule, 'tcType' | 'message'>): AudioRule =>
  ({ id: `${over.tcType}-${over.message}`, readSymbol: false, ...over })

const pr = (message: string) => ({ type: 'news', symbol: 'ABCD', message })
const filing = (message: string) => ({ type: 'filing', symbol: 'ABCD', message })

describe('modes', () => {
  const rules: AudioRule[] = [
    rule({ tcType: 'Scanner', message: 'ALL', audioUrl: 'scanner.wav' }),
    rule({ tcType: 'Webhook', message: 'MOST', audioUrl: 'webhook.wav' }),
    rule({ tcType: 'Webhook', message: 'breakout', audioUrl: 'breakout.wav' }),
    rule({ tcType: 'Press Release', message: 'SOME' }),
    rule({ tcType: 'Press Release', message: 'offering', audioUrl: 'offering.wav' }),
    rule({ tcType: 'Catalyst PR', message: 'NONE' }),
  ]
  const clip = (a: { type: string; symbol: string; message: string }) =>
    resolveAudio(a, rules)?.steps.find(s => s.kind === 'clip')

  it('ALL plays for every alert of the type', () => {
    expect(clip({ type: 'scanner', symbol: 'X', message: 'anything' })).toEqual({ kind: 'clip', url: 'scanner.wav' })
  })
  it('MOST plays the keyword sound on a match…', () => {
    expect(clip({ type: 'tradingview', symbol: 'X', message: 'VWAP Breakout long' })).toEqual({ kind: 'clip', url: 'breakout.wav' })
  })
  it('…and the fallback otherwise', () => {
    expect(clip({ type: 'tradingview', symbol: 'X', message: 'RSI cross' })).toEqual({ kind: 'clip', url: 'webhook.wav' })
  })
  it('SOME plays only on a keyword match', () => {
    expect(clip(pr('Prices $10M public offering'))).toEqual({ kind: 'clip', url: 'offering.wav' })
    expect(resolveAudio(pr('Reports Q3 earnings'), rules)).toBeNull()
  })
  it('NONE is silent', () => {
    expect(resolveAudio({ type: 'catalyst', symbol: 'X', message: 'anything' }, rules)).toBeNull()
  })
  it('a type with no records is silent', () => {
    expect(resolveAudio(filing('S-3'), rules)).toBeNull()
  })
  it('alert types outside the scope (tweets, rss) never sound', () => {
    expect(resolveAudio({ type: 'tweet', symbol: 'X', message: 'offering' }, rules)).toBeNull()
  })
})

describe('keywords', () => {
  it('are case-insensitive substrings', () => {
    expect(keywordMatches('Press Release', 'Private Placement', 'announces $5M PRIVATE PLACEMENT')).toBe(true)
  })
  it('the longest match wins: S-1/A beats S-1', () => {
    const rules = [
      rule({ tcType: 'Filing', message: 'SOME' }),
      rule({ tcType: 'Filing', message: 'S-1', audioUrl: 's1.wav' }),
      rule({ tcType: 'Filing', message: 'S-1/A', audioUrl: 's1a.wav' }),
    ]
    expect(resolveAudio(filing('S-1/A: Amendment'), rules)?.steps).toEqual([{ kind: 'clip', url: 's1a.wav' }])
    expect(resolveAudio(filing('S-1: Registration'), rules)?.steps).toEqual([{ kind: 'clip', url: 's1.wav' }])
  })
  it('filing codes match whole: S-1 is not S-11, F-1 is not F-10', () => {
    expect(keywordMatches('Filing', 'S-1', 'S-11: REIT registration')).toBe(false)
    expect(keywordMatches('Filing', 'F-1', 'F-10: Canadian issuer')).toBe(false)
    expect(keywordMatches('Filing', 'S-1', 'S-1/A: Amendment')).toBe(true)
    expect(keywordMatches('Filing', '424B5', '424B5: Prospectus')).toBe(true)
  })
})

describe('speech', () => {
  it('spells the ticker', () => {
    expect(spellSymbol('aapl')).toBe('A A P L')
  })
  it('reads prices as money', () => {
    expect(priceWords(4.25)).toBe('4 dollars and 25 cents')
    expect(priceWords(12)).toBe('12 dollars')
    expect(priceWords(1.01)).toBe('1 dollar and 1 cent')
    expect(priceWords(0.85)).toBe('85 cents')
    expect(priceWords(0.0451)).toBe('4.51 cents')
  })
  it('reads the symbol, then plays the clip', () => {
    const rules = [rule({ tcType: 'Halts', message: 'ALL', audioUrl: 'halt.wav', readSymbol: true })]
    expect(resolveAudio({ type: 'halt', symbol: 'ABCD', message: 'LULD' }, rules)?.steps).toEqual([
      { kind: 'speak', text: 'A B C D' },
      { kind: 'clip', url: 'halt.wav' },
    ])
  })
})

describe("built-in defaults follow Justin's list", () => {
  const steps = (a: { type: string; symbol: string; message: string }, price?: number) =>
    resolveAudio(a, DEFAULT_AUDIO_RULES, { price })?.steps ?? null

  it('40% scan → scanner sound, no speech', () => {
    expect(steps({ type: 'scanner', symbol: 'ABCD', message: '▲ 40% intraday' })).toEqual([{ kind: 'clip', url: 'builtin:scanner' }])
  })
  it('TradingView webhooks and catalyst PRs → none', () => {
    expect(steps({ type: 'tradingview', symbol: 'ABCD', message: 'x' })).toBeNull()
    expect(steps({ type: 'catalyst', symbol: 'ABCD', message: 'x' })).toBeNull()
  })
  it('PR offering → offering sound; private placement → pp sound; other PRs → none', () => {
    expect(steps(pr('ABCD Announces Pricing of Public Offering'))).toEqual([{ kind: 'clip', url: 'builtin:offering' }])
    expect(steps(pr('ABCD closes private placement'))).toEqual([{ kind: 'clip', url: 'builtin:pp' }])
    expect(steps(pr('ABCD reports earnings'))).toBeNull()
  })
  it('S-3 filing → shelf sound; other filings → none', () => {
    expect(steps(filing('S-3: Registration statement'))).toEqual([{ kind: 'clip', url: 'builtin:shelf' }])
    expect(steps(filing('8-K: Current report'))).toBeNull()
  })
  it('price alert → its own sound', () => {
    expect(steps({ type: 'price', symbol: 'ABCD', message: 'Price hit upper alert' }, 4.25)).toEqual([
      { kind: 'clip', url: 'builtin:price' },
    ])
  })
  it('phase 1: nothing is spoken by default (Dec 2 call)', () => {
    expect(DEFAULT_AUDIO_RULES.every(r => !r.readSymbol)).toBe(true)
    expect(DEFAULT_AUDIO_RULES.filter(r => !['NONE', 'SOME'].includes(r.message)).every(r => r.audioUrl)).toBe(true)
  })
})

describe('halts arrive as TradingView alerts', () => {
  const rules = [
    rule({ tcType: 'Webhook', message: 'NONE' }),
    rule({ tcType: 'Halts', message: 'ALL', audioUrl: 'halt.wav', readSymbol: true }),
  ]
  const tv = (message: string) => ({ type: 'tradingview', symbol: 'GMM', message })

  it('an LULD halt title plays the Halts sound, not the Webhook rule', () => {
    expect(resolveAudio(tv('GMM -- Halted Up -- 1st Halt -- $22,916,368 in volume'), rules)).toMatchObject({
      tcType: 'Halts', category: 'halts',
      steps: [{ kind: 'speak', text: 'G M M' }, { kind: 'clip', url: 'halt.wav' }],
    })
    expect(isHaltMessage('GMM -- Halted Down -- 2nd Halt -- $310,004 in volume')).toBe(true)
    expect(isHaltMessage('GMM -- Halted -- 3rd Halt -- $250,000 in volume')).toBe(true)
  })
  it('news halts too', () => {
    expect(isHaltMessage('GMM -- News Pending -- Resumption TBD')).toBe(true)
    expect(isHaltMessage('GMM -- News Pending -- Est. Resumption 7:30 AM')).toBe(true)
  })
  it('an ordinary TradingView alert is still a Webhook', () => {
    expect(resolveAudio(tv('GMM crossed VWAP'), rules)).toBeNull()
    expect(isHaltMessage('GMM halted trading pending news, says CEO')).toBe(false)
  })
})

describe('Airtable records → rules', () => {
  const att = (id: string) => [{ id, url: `https://dl.airtable.com/${id}`, filename: `${id}.wav` }]
  const fileUrl = (a: { id: string }) => `/api/audio-rules/file?id=${a.id}`

  it('maps the columns, serves files from TC, not Airtable', () => {
    const { rules, warnings } = rulesFromAirtable([
      { id: 'rec1', fields: { 'TC Alert Type': 'Scanner', 'TC Alert Message': 'ALL', 'Audio File': att('attScan123') } },
      { id: 'rec2', fields: { 'TC Alert Type': 'Filing', 'TC Alert Message': 'SOME' } },
      { id: 'rec3', fields: { 'TC Alert Type': 'Filing', 'TC Alert Message': 'S-3', 'Audio File': att('attShelf12') } },
    ], fileUrl)
    expect(warnings).toEqual([])
    expect(rules).toEqual([
      { id: 'rec1', tcType: 'Scanner', message: 'ALL', audioUrl: '/api/audio-rules/file?id=attScan123', readSymbol: false },
      { id: 'rec2', tcType: 'Filing', message: 'SOME', audioUrl: undefined, readSymbol: false },
      { id: 'rec3', tcType: 'Filing', message: 'S-3', audioUrl: '/api/audio-rules/file?id=attShelf12', readSymbol: false },
    ])
  })

  it('an optional "Read Symbol" checkbox turns speech on for that record', () => {
    const { rules } = rulesFromAirtable([
      { id: 'rec1', fields: { 'TC Alert Type': 'Filing', 'TC Alert Message': 'S-3', 'Audio File': att('attShelf12'), 'Read Symbol': true } },
    ], fileUrl)
    expect(rules[0].readSymbol).toBe(true)
  })

  it('skips a record with no audio file (and warns)', () => {
    const { rules, warnings } = rulesFromAirtable([
      { id: 'rec1', fields: { 'TC Alert Type': 'Scanner', 'TC Alert Message': 'ALL' } },
    ], fileUrl)
    expect(rules).toEqual([])
    expect(warnings[0]).toMatch(/no sound file/)
  })

  it('skips unknown types and flags duplicate mode records', () => {
    const { rules, warnings } = rulesFromAirtable([
      { id: 'rec1', fields: { 'TC Alert Type': 'Tweets', 'TC Alert Message': 'ALL', 'Audio File': att('attTweet12') } },
      { id: 'rec2', fields: { 'TC Alert Type': 'Webhook', 'TC Alert Message': 'NONE' } },
      { id: 'rec3', fields: { 'TC Alert Type': 'Webhook', 'TC Alert Message': 'ALL', 'Audio File': att('attHook123') } },
    ], fileUrl)
    expect(rules.map(r => r.id)).toEqual(['rec2', 'rec3'])
    expect(warnings.join(' ')).toMatch(/unknown TC Alert Type "Tweets"/)
    expect(warnings.join(' ')).toMatch(/Webhook: 2 mode records/)
  })

  it('reads loose type names ("Halt", "Price Alert")', () => {
    const { rules } = rulesFromAirtable([
      { id: 'rec1', fields: { 'TC Alert Type': 'Halt', 'TC Alert Message': 'ALL', 'Audio File': att('attHalt123') } },
      { id: 'rec2', fields: { 'TC Alert Type': 'Price Alert', 'TC Alert Message': 'ALL', 'Audio File': att('attPrice12') } },
    ], fileUrl)
    expect(rules.map(r => r.tcType)).toEqual(['Halts', 'TC Price Alert'])
  })
})
