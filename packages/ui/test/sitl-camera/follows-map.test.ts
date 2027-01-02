/** What a simulated vehicle's camera is told of the map's settings and of the weather, as the main window has them. */
import { expect, it, vi } from 'vitest'
import { create } from 'zustand'
import { nothing, type Field, type Grid } from '../../src/map/weather.ts'
import type { ToCamera } from '../../src/sitl/camera/camera.worker.ts'

const sees = vi.hoisted(() => ({ visibility: undefined as number | undefined, asked: 0 }))
vi.mock('../../src/components/dialogs.tsx', () => ({ showError: vi.fn() }))
vi.mock('../../src/stores/clients.ts', () => ({ services: { call: () => new Promise(() => undefined), on: () => undefined }, desktop: { call: () => Promise.resolve(), on: () => undefined } }))
vi.mock('../../src/stores/vehicles.ts', () => ({ useVehicles: create(() => ({ vehicles: { v: { sysid: 1, compid: 1 } } })), readField: (name: string) => ({ lat: 48.85, lng: 2.35, armed: true })[name] }))
vi.mock('../../src/sitl/run.ts', () => ({ simulated: () => [{ vehicles: ['v'] }], useSitl: create(() => ({ status: { instances: [{ instance: 0, sysid: 1, camera: { on: true } }] } })) }))
vi.mock('../../src/map/weather-source.ts', () => ({
  forecastOf: (grid: Grid): Promise<Field> => { sees.asked++; return Promise.resolve({ grid, rows: grid.points.map(() => ({ ...nothing.rows[0]!, visibility: sees.visibility, ground: 40 })) }) },
  satelliteOf: () => Promise.resolve(undefined), radarOf: () => Promise.resolve(undefined),
}))
vi.mock('../../src/map/heights.ts', () => ({ groundOf: () => undefined, onGround: () => () => undefined }))
vi.mock('../../src/map/wind-source.ts', () => ({ ceilingNow: () => Promise.resolve(undefined), cloudNow: () => Promise.resolve(undefined) }))

it('has the map’s Fog / haze: as much as is set, or the weather’s', async () => {
  vi.useFakeTimers()
  const told: ToCamera[] = []
  vi.stubGlobal('Worker', class { postMessage(m: ToCamera) { told.push(m) } })
  const { followCameras } = await import('../../src/sitl/camera/index.ts'), { writeSetting } = await import('../../src/stores/settings.ts'), { airFor, hazeOf } = await import('../../src/map/air.ts')
  const air = async () => {
    await vi.advanceTimersByTimeAsync(2100)
    return told.findLast((m) => m.t === 'weather')!.air
  }
  followCameras()
  expect(await air()).toEqual(airFor(0.1))
  writeSetting('Map_Haze', 80)
  expect(await air()).toEqual(airFor(hazeOf(80)))
  expect(sees.asked).toBe(0)
  // the clouds have no say in it
  writeSetting('Weather_Clouds', 'Realtime')
  expect(await air()).toEqual(airFor(hazeOf(80)))
  // no word yet of how far one sees there: clear, whatever was set
  writeSetting('Weather_Fog', 'Realtime')
  expect(await air()).toEqual(airFor(0))
  sees.visibility = 700
  expect(await air()).toEqual(airFor(0, { visibility: 700, ground: 40, rain: 0 }))
  writeSetting('Weather_Fog', 'Decorative')
  expect(await air()).toEqual(airFor(hazeOf(80)))
  vi.useRealTimers()
  vi.unstubAllGlobals()
})
