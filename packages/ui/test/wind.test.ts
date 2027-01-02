import { expect, it } from 'vitest'
import { nextUnit, plannerUnits } from '@tgcs/core/dashboard/units.ts'
import { displayUnits } from '@tgcs/core/util/units.ts'
import { outOfPlace } from '../src/map/clouds.ts'
import { filesFor, half, heightFor, HEIGHTS, pictureOf, pieceOf, timeFor, windColor, windIn } from '../src/map/wind.ts'

const at = (setting: string, bar: number, vehicle = 0, was?: number) => HEIGHTS[heightFor(setting, bar, vehicle, was)]!.height

it('shows the wind as high as the scale bar is long, or at the height that is set', () => {
  expect([20, 100, 200, 500, 1000, 2000, 5000, 10_000, 1_000_000].map((bar) => at('Auto', bar))).toEqual([10, 100, 100, 500, 800, 1500, 5500, 9000, 12000])
  expect(at('1500', 20)).toBe(1500)
  // a vehicle that is up has the wind up there
  expect(at('Auto', 20, 80)).toBe(100)
  expect(at('Auto', 20, 47, 1)).toBe(100)
  expect(at('Auto', 20, 47, 0)).toBe(10)
})

it('has a color for each speed, which the dial shares with the lines on the map', () => {
  expect([0, 7, 14, 24, 60].map(windColor)).toEqual(['rgb(209 209 209)', 'rgb(96 245 209)', 'rgb(255 219 119)', 'rgb(255 131 127)', 'rgb(255 131 127)'])
  // half of the way from the one to the next
  expect(windColor(10.5)).toBe('rgb(175 232 164)')
})

it('keeps the weather over the imagery, also after that was exchanged', () => {
  const right = ['ground', 'base:1', 'shadows-3', 'clouds', 'rain-4', 'wind', 'vehicle-models', 'scene-3d']
  expect(outOfPlace(right)).toBeUndefined()
  expect(outOfPlace(['ground', 'base:1', 'clouds'])).toBeUndefined()
  // the sky and its air are under all of it, and the sun's glare over it
  expect(outOfPlace(['atmosphere', 'sun-glare', 'clouds', 'scene-3d'])).toEqual({ ids: ['atmosphere', 'clouds', 'sun-glare'], before: 'scene-3d' })
  expect(outOfPlace(['fog', 'clouds', 'rain-1', 'scene-3d'])).toEqual({ ids: ['clouds', 'fog', 'rain-1'], before: 'scene-3d' })
  expect(outOfPlace(['ground', 'shadows-3', 'clouds', 'atmosphere', 'vehicle-models'])).toEqual({ ids: ['atmosphere', 'shadows-3', 'clouds'], before: 'vehicle-models' })
  // and the ground round the poles under that
  expect(outOfPlace(['ground', 'atmosphere', 'clouds', 'poles'])).toEqual({ ids: ['poles', 'atmosphere', 'clouds'], before: undefined })
  // the rain shows over the clouds
  expect(outOfPlace(['ground', 'rain-3', 'clouds', 'wind', 'base:2'])).toEqual({ ids: ['clouds', 'rain-3', 'wind'], before: undefined })
  expect(outOfPlace(['wind', 'base:2', 'clouds', 'vehicle-models'])).toEqual({ ids: ['clouds', 'wind'], before: 'vehicle-models' })
})

it('asks for the newest run that can be there, and then for those before it', () => {
  const now = Date.parse('2026-12-28T08:40:00Z'), time = timeFor(now)
  expect(new Date(time).toISOString()).toBe('2026-12-28T09:00:00.000Z')
  const files = filesFor(time, now)
  expect(files[0]).toBe('https://noaa-gfs-bdp-pds.s3.amazonaws.com/gfs.20261228/00/atmos/gfs.t00z.pgrb2.0p25.f009')
  expect(files[1]).toContain('gfs.20261227/18/atmos/gfs.t18z.pgrb2.0p25.f015')
})

it('finds the wind of a level in the index', () => {
  const index = '1:0:d=2026122718:TMP:850 mb:6 hour fcst:\n2:100:d=2026122718:UGRD:850 mb:6 hour fcst:\n3:300:d=2026122718:VGRD:850 mb:6 hour fcst:\n4:550:d=2026122718:ABSV:850 mb:6 hour fcst:\n'
  expect(pieceOf(index, '850 mb')).toEqual([100, 549])
  expect(pieceOf(index, '500 mb')).toBeUndefined()
  expect(pieceOf('<html></html>', '850 mb')).toBeUndefined()
})

it('keeps the wind at the places the model has it for, as east and south', () => {
  const grid = { width: 36, height: 19, north: 90, west: 0, step: 10 }, count = 36 * 19
  const east = Float32Array.from({ length: count }, (_, i) => i % 36), north = Float32Array.from({ length: count }, (_, i) => 90 - Math.floor(i / 36) * 10)
  const { width, height, pixels } = pictureOf({ ...grid, values: east }, { ...grid, values: north }), at = (column: number, row: number) => [...pixels.subarray((row * 36 + column) * 2, (row * 36 + column) * 2 + 2)]
  expect([width, height]).toEqual([36, 19])
  expect(at(5, 2)).toEqual([half(5), half(-70)])
  expect(at(35, 17)).toEqual([half(35), half(80)])
  // a piece of the world is not laid over all of it
  expect(() => pictureOf({ ...grid, step: 5, values: east }, { ...grid, step: 5, values: north })).toThrow(RangeError)
})

it('has numbers as half floats', () => {
  expect([0, 1, -2, 0.5, 45.5, 1e9].map(half)).toEqual([0, 0x3c00, 0xc000, 0x3800, 0x51b0, 0x7bff])
})

it('reads the wind at a place as the particles have it, also over the seam of the map', () => {
  // four columns from 0° east and three rows: from the west at 10 m/s, and in the last column from the north
  const pixels = new Uint16Array(4 * 3 * 2)
  for (let i = 0; i < 12; i++) pixels[i * 2 + (i % 4 === 3 ? 1 : 0)] = half(10)
  const wind = { width: 4, height: 3, west: 0, pixels }
  expect(windIn(wind, 0, 90)).toEqual({ speed: 10, from: 270 })
  expect(windIn(wind, -90, -90)).toEqual({ speed: 10, from: 0 })
  const seam = windIn(wind, 45, -45)
  expect(seam.speed).toBeCloseTo(Math.SQRT1_2 * 10)
  expect(seam.from).toBeCloseTo(315)
})

it('goes through the units of a dashboard, from the planner\'s on', () => {
  const knots = plannerUnits(displayUnits({ speedunits: 'knots' })), seen = ['']
  for (let i = 0; i < 6; i++) seen.push(nextUnit('speed', seen.at(-1)!, knots)!.key)
  expect(seen.slice(1)).toEqual(['ft/s', 'm/s', 'km/h', 'mph', 'kn', 'ft/s'])
})
