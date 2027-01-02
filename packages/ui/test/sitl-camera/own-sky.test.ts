/** The clouds and the rain in a simulated vehicle's camera are those of its own place: turning the globe gave it other ones. */
import { expect, it, vi } from 'vitest'
import { create } from 'zustand'
import type { Satellite } from '../../src/map/satellite.ts'
import { nothing, type Grid } from '../../src/map/weather.ts'
import type { ToCamera } from '../../src/sitl/camera/camera.worker.ts'
import { mercator } from '../../src/sitl/camera/layers.ts'

const has = vi.hoisted(() => ({ lat: 48.85, lng: 2.35, of: new Map<string, unknown>() }))
vi.mock('../../src/components/dialogs.tsx', () => ({ showError: vi.fn() }))
vi.mock('../../src/stores/clients.ts', () => ({ services: { call: () => new Promise(() => undefined), on: () => undefined }, desktop: { call: () => Promise.resolve(), on: () => undefined } }))
vi.mock('../../src/stores/vehicles.ts', () => ({ useVehicles: create(() => ({ vehicles: { v: { sysid: 1, compid: 1 } } })), readField: (name: string) => ({ lat: has.lat, lng: has.lng, armed: true })[name] }))
vi.mock('../../src/sitl/run.ts', () => ({ simulated: () => [{ vehicles: ['v'] }], useSitl: create(() => ({ status: { instances: [{ instance: 0, sysid: 1, camera: { on: true } }] } })) }))
vi.mock('../../src/map/heights.ts', () => ({ groundOf: () => 40, onGround: () => () => undefined }))
vi.mock('../../src/map/wind-source.ts', () => ({ ceilingNow: () => Promise.resolve(undefined), cloudNow: () => Promise.resolve(undefined) }))
// each area's picture is the same one until there is a newer
vi.mock('../../src/map/weather-source.ts', () => ({
  forecastOf: (grid: Grid) => Promise.resolve({ grid, rows: grid.points.map(() => ({ ...nothing.rows[0]!, rain: 1, minutes: 60 })) }),
  radarOf: () => Promise.resolve(undefined),
  satelliteOf: ({ left, top, step, size }: Grid) => {
    const key = `${left} ${top} ${step}`
    if (!has.of.has(key)) has.of.set(key, { frames: [], level: 0, left, top, span: step * size, size: 1, pixels: new Uint8Array(4) })
    return Promise.resolve(has.of.get(key) as Satellite)
  },
}))

it('has the clouds and the rain of its own place, whatever the map shows', async () => {
  vi.useFakeTimers()
  const told: ToCamera[] = [], skies = () => told.flatMap((m) => (m.t === 'sky' && m.sky ? [m.sky] : []))
  vi.stubGlobal('Worker', class { postMessage(m: ToCamera) { told.push(m) } })
  const { followCameras } = await import('../../src/sitl/camera/index.ts'), { writeSetting } = await import('../../src/stores/settings.ts'), { useShownRain, useShownSky } = await import('../../src/map/shown-sky.ts')
  writeSetting('Weather_Clouds', 'Realtime')
  writeSetting('Weather_Rain', 'True')
  followCameras()
  await vi.advanceTimersByTimeAsync(4000)
  const { x, y } = mercator(has.lat, has.lng), mine = skies().at(-1)!, known = told.length
  expect(mine.low).toBeGreaterThan(0)
  for (const tier of ['local', 'region', 'world'] as const) {
    const { left, top, span } = mine.tiers[tier]!
    expect(x > left && x < left + span && y > top && y < top + span, tier).toBe(true)
  }
  expect(told.findLast((m) => m.t === 'weather')!.rain).toBe(1)

  // the globe is turned to its other side, where the sky is another and it is dry
  const there = { ...mine.tiers.local!, left: 0.9 }
  useShownSky.setState({ sky: { ...mine, tiers: { local: there }, low: 2000, base: 2000 } })
  useShownRain.setState({ rain: { radar: { at: () => 0 }, field: undefined } })
  await vi.advanceTimersByTimeAsync(4000)
  expect(told.slice(known).filter((m) => m.t === 'sky')).toEqual([])
  expect(told.findLast((m) => m.t === 'weather')!.rain).toBe(1)

  // it has others as it flies away itself
  has.lng = 60
  await vi.advanceTimersByTimeAsync(4000)
  const now = skies().at(-1)!.tiers.local!, at = mercator(has.lat, has.lng)
  expect(at.x > now.left && at.x < now.left + now.span).toBe(true)
  // and none once they are off
  writeSetting('Weather_Clouds', 'Off')
  await vi.advanceTimersByTimeAsync(1100)
  expect(told.findLast((m) => m.t === 'sky')).toEqual({ t: 'sky', sky: undefined, clear: true })
  vi.useRealTimers()
  vi.unstubAllGlobals()
})
