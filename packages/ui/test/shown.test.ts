/** Which screen is in sight (shell/shown.ts): what loops and maps follow to rest while nobody can see them. */
import { createElement, type ReactNode } from 'react'
import { renderToString } from 'react-dom/server'
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import type { Screen } from '../src/shell/navigation.ts'
import type * as ShownModule from '../src/shell/shown.ts'

/** The window, as the page sees it: hidden while minimized. */
const page = Object.assign(new EventTarget(), { visibilityState: 'visible' as DocumentVisibilityState })
const turn = (to: DocumentVisibilityState) => {
  page.visibilityState = to
  page.dispatchEvent(new Event('visibilitychange'))
}
let m: typeof ShownModule
beforeAll(async () => {
  vi.stubGlobal('document', page)
  vi.resetModules()
  m = await import('../src/shell/shown.ts')
})
afterAll(() => { vi.unstubAllGlobals() })
beforeEach(() => {
  turn('visible')
  m.setScreenInSight('all')
})

describe('which screen is in sight', () => {
  it('counts every screen in sight until the frame says which one is', () => {
    expect(m.screenInSight()).toBe('all')
    expect([m.isScreenShown('fly'), m.isScreenShown('plan'), m.isScreenShown()]).toEqual([true, true, true])
  })
  it('has the one the frame shows in sight, and no other', () => {
    m.setScreenInSight('sitl')
    expect([m.isScreenShown('sitl'), m.isScreenShown('plan'), m.isScreenShown('setup')]).toEqual([true, false, false])
    // with none named, the window alone
    expect(m.isScreenShown()).toBe(true)
  })
  it('has none in sight while a page lies over them all', () => {
    m.setScreenInSight('none')
    expect([m.isScreenShown('setup'), m.isScreenShown('plan'), m.isScreenShown()]).toEqual([false, false, true])
  })
  it('has FLY go on behind another screen and a page, and says that it is behind them', () => {
    expect(m.isBehind('fly')).toBe(false)
    for (const over of ['plan', 'none'] as const) {
      m.setScreenInSight(over)
      expect([m.isScreenShown('fly'), m.isBehind('fly')]).toEqual([true, true])
    }
    turn('hidden')
    expect(m.isScreenShown('fly')).toBe(false)
  })
  it('has nothing in sight while the window is hidden or minimized', () => {
    m.setScreenInSight('fly')
    turn('hidden')
    expect([m.windowShown(), m.isScreenShown('fly'), m.isScreenShown()]).toEqual([false, false, false])
    turn('visible')
    expect(m.isScreenShown('fly')).toBe(true)
  })
})

describe('being told', () => {
  it('tells when a screen goes out of sight and comes back, once each, and not of the others turning', () => {
    m.setScreenInSight('plan')
    const told: boolean[] = []
    const stop = m.onScreenShown('plan', (shown) => told.push(shown))
    m.setScreenInSight('fly')
    m.setScreenInSight('setup')
    m.setScreenInSight('setup')
    m.setScreenInSight('plan')
    expect(told).toEqual([false, true])
    stop()
    m.setScreenInSight('fly')
    expect(told).toEqual([false, true])
  })
  it('tells when the window is minimized and back, and not while its screen is out of sight anyway', () => {
    m.setScreenInSight('fly')
    const fly: boolean[] = [], plan: boolean[] = []
    const stops = [m.onScreenShown('fly', (s) => fly.push(s)), m.onScreenShown('plan', (s) => plan.push(s))]
    turn('hidden')
    turn('visible')
    expect(fly).toEqual([false, true])
    expect(plan).toEqual([])
    for (const stop of stops) stop()
  })
  it('lets one stop being told while it is being told', () => {
    m.setScreenInSight('plan')
    const told: string[] = []
    const first = m.onScreenShown('plan', () => { told.push('first'); first() })
    const second = m.onScreenShown('plan', () => told.push('second'))
    m.setScreenInSight('fly')
    m.setScreenInSight('plan')
    expect(told).toEqual(['first', 'second', 'second'])
    second()
  })
  it('hands code outside React the same sight of a screen each time', () => {
    expect(m.sightOf('fly')).toBe(m.sightOf('fly'))
    const sight = m.sightOf('plan'), told: boolean[] = []
    m.setScreenInSight('fly')
    expect(sight.shown()).toBe(false)
    const stop = sight.onChange((s) => told.push(s))
    m.setScreenInSight('plan')
    expect([sight.screen, sight.shown(), told]).toEqual(['plan', true, [true]])
    stop()
  })
})

describe('in a component', () => {
  const render = (el: ReactNode) => renderToString(el)
  const Probe = ({ screen }: { screen?: Screen }) => `${m.useScreenShown(screen)} ${m.useSight().screen ?? '-'}`
  const on = (screen: Screen, child: ReactNode) => createElement(m.ScreenOf, { value: screen }, child)
  it('is told the screen it is on, and whether that is in sight', () => {
    m.setScreenInSight('fly')
    expect(render(on('fly', createElement(Probe)))).toBe('true fly')
    expect(render(on('plan', createElement(Probe)))).toBe('false plan')
  })
  it('outside the screens, is in sight as long as the window is', () => {
    m.setScreenInSight('plan')
    expect(render(createElement(Probe))).toBe('true -')
    turn('hidden')
    expect(render(createElement(Probe))).toBe('false -')
  })
  it('can ask of a screen by its name', () => {
    m.setScreenInSight('plan')
    expect(render(on('fly', createElement(Probe, { screen: 'plan' })))).toBe('true fly')
  })
})
