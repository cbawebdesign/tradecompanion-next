import { describe, it, expect, afterEach } from 'vitest'
import { isPopoutWindow } from '../lib/popout'
import { planAlertAudio } from '../lib/alertAudio'

const g = globalThis as any
const at = (pathname: string) => { g.window = { location: { pathname } } }

describe('pop-out windows', () => {
  afterEach(() => { delete g.window; delete g.speechSynthesis })

  it('are the /pop/* routes only', () => {
    at('/pop/alertbar'); expect(isPopoutWindow()).toBe(true)
    at('/pop/watchlist'); expect(isPopoutWindow()).toBe(true)
    at('/'); expect(isPopoutWindow()).toBe(false)
    at('/popular'); expect(isPopoutWindow()).toBe(false)
    delete g.window; expect(isPopoutWindow()).toBe(false)
  })

  it('stay silent — the main window plays the alert', () => {
    at('/pop/alertbar')
    const plan = planAlertAudio({ id: 'x', symbol: 'ARAI', message: 'ARAI news', type: 'scanner', color: '', timestamp: new Date(), read: false })
    expect(plan).toEqual({ silent: 'popout' })
  })
})
