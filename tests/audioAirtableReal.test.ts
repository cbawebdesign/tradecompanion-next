import { describe, it, expect } from 'vitest'
import { resolveAudio, rulesFromAirtable, type AirtableRecord } from '@/lib/audioRules'
import records from './fixtures/audio-airtable.json'

/**
 * Justin's actual audio table (Dec 6, file links removed). Its shape differs
 * from the first guess: the sound is in "Attachments" ("Audio File" is a text
 * column with the file name), halts are Webhook keyword rules, and one
 * keyword is typed with quotes ("X Brief").
 */
const fileUrl = (a: { id: string }) => `/f/${a.id}`
const { rules, warnings } = rulesFromAirtable(records as AirtableRecord[], fileUrl)
const file = (id: string) => `/f/${id}`
const play = (type: string, message: string, symbol = 'ABCD') =>
  resolveAudio({ type, symbol, message }, rules)

describe("Justin's audio table", () => {
  it('every record becomes a rule; nothing skipped', () => {
    expect(rules).toHaveLength(records.length)
    expect(warnings.filter(w => /skipped|unknown/.test(w))).toEqual([])
  })

  it('reads the sound from Attachments', () => {
    expect(play('scanner', '▲ 40% intraday')?.steps).toEqual([{ kind: 'clip', url: file('attxNMPT5tn5cKb6N') }])
  })

  it('halts play the Webhook "Halted Up/Down" sounds, in the Halts category', () => {
    expect(play('tradingview', 'GMM -- Halted Up -- 1st Halt -- $22,916,368 in volume')).toMatchObject({
      category: 'halts', steps: [{ kind: 'clip', url: file('attxkC3mMZKNICh0X') }],
    })
    expect(play('tradingview', 'GMM -- Halted Down -- 2nd Halt -- $310,004 in volume')?.steps)
      .toEqual([{ kind: 'clip', url: file('attGEbnotgIR5k9eM') }])
  })

  it('TradingView keywords, including the quoted "X Brief"', () => {
    expect(play('tradingview', 'ABCD Bullish Reclaim 5m')?.steps).toEqual([{ kind: 'clip', url: file('attz1aIjBoGSrZUmf') }])
    expect(play('tradingview', 'X Brief: ABCD trending')?.steps).toEqual([{ kind: 'clip', url: file('attYH55ShrMmFu0cz') }])
    expect(play('tradingview', 'ABCD something else')).toBeNull() // Webhook is SOME
  })

  it('filings: specific forms get their own sound, the rest the general one (MOST)', () => {
    expect(play('filing', 'S-1/A: Amended registration')?.steps).toEqual([{ kind: 'clip', url: file('att4ef9JwUxN7uWiC') }])
    expect(play('filing', 'S-1: Registration statement')?.steps).toEqual([{ kind: 'clip', url: file('attGVCmAzKLkokZ5C') }])
    expect(play('filing', '424B5: Prospectus')?.steps).toEqual([{ kind: 'clip', url: file('attjLOt4CTge0WWve') }]) // type typed "Filing "
    expect(play('filing', '8-K: Current report')?.steps).toEqual([{ kind: 'clip', url: file('att2mJRheyMBPc2R1') }])
  })

  it('press releases, catalysts and price alerts: ALL', () => {
    expect(play('news', 'ABCD reports earnings')?.steps).toEqual([{ kind: 'clip', url: file('attHjKhUEsqac8bK6') }])
    expect(play('catalyst', 'ABCD wins contract')?.steps).toEqual([{ kind: 'clip', url: file('attWACPo0ospt7CM3') }])
    expect(play('price', 'Price hit upper alert')?.steps).toEqual([{ kind: 'clip', url: file('attFmJNBbKkVHHuFh') }])
  })

  it('Trade Exchange is NONE; nothing is spoken', () => {
    expect(play('trade_exchange', 'anything')).toBeNull()
    expect(rules.every(r => !r.readSymbol)).toBe(true)
  })
})
