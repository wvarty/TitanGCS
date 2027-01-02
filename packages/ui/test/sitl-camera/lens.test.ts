/** The rain on a simulated vehicle's camera: how the drops on its lens come, run and go, and how hard the map says it rains. */
import { describe, expect, it } from 'vitest'
import { rainSeen } from '../../src/map/rain-map.ts'
import { rainAt } from '../../src/map/shown-sky.ts'
import { nothing } from '../../src/map/weather.ts'
import { DROP_FLOATS, dropsIn, LensWater, MOST_DROPS, type Weather } from '../../src/sitl/camera/lens.ts'
import { rainIn, RainOnLens } from '../../src/sitl/camera/rain.ts'

const hover: Weather = { rate: 30, drops: [0, -6.5, 0], air: [0, 0, 0], down: [0, -1], shake: false, wide: 16 / 9 }
const fast: Weather = { ...hover, drops: [0, -6.5, 25], air: [0, 0, 25] }
function after(seconds: number, w: Weather, water = new LensWater()): LensWater {
  for (let t = 0; t < seconds; t += 1 / 30) water.step(1 / 30, w)
  return water
}
const whole = (water: LensWater) => water.drops.filter((d) => !d.film)

describe('the drops on the lens', () => {
  it('are none without rain, and dry up after it', () => {
    expect(after(5, { ...hover, rate: 0 }).drops).toHaveLength(0)
    const water = after(5, hover)
    expect(water.drops.length).toBeGreaterThan(5)
    expect(after(90, { ...hover, rate: 0 }, water).drops).toHaveLength(0)
  })
  it('come more often in harder rain, and to a faster vehicle', () => {
    expect(dropsIn(0)).toBe(0)
    expect(dropsIn(50)).toBeGreaterThan(dropsIn(5))
    const hits = (w: Weather) => whole(after(1, w)).length
    expect(hits(fast)).toBeGreaterThan(hits(hover) * 2)
    expect(hits({ ...hover, rate: 60 })).toBeGreaterThan(hits({ ...hover, rate: 2 }))
  })
  const one = (x: number, y: number, r: number) => {
    const water = new LensWater()
    water.drops.push({ x, y, vx: 0, vy: 0, r, still: 1, life: 99, run: 0, leaves: r, seed: 0.3, film: false })
    return water
  }
  const dry = { ...hover, rate: 0 }
  it('hold on to the glass while small, and run down it when heavy, whichever way is down', () => {
    expect(after(2, dry, one(0, 0, 0.03)).drops[0]).toMatchObject({ x: 0, y: 0 })
    const heavy = after(0.4, dry, one(0, 0, 0.17)).drops[0]!
    expect(heavy.y).toBeLessThan(-0.1)
    // banked to the right all the way: down is to the picture's right
    const banked = after(0.4, { ...dry, down: [1, 0] }, one(0, 0, 0.17)).drops[0]!
    expect(banked.x).toBeGreaterThan(0.1)
    expect(Math.abs(banked.y)).toBeLessThan(banked.x)
  })
  it('are blown outward at speed', () => {
    const at = (x: number, y: number) => after(0.3, { ...fast, rate: 0 }, one(x, y, 0.09)).drops[0]!
    expect(at(0.7, 0.4).x).toBeGreaterThan(0.75)
    expect(at(-0.7, 0.4).x).toBeLessThan(-0.75)
  })
  it('leave water behind as they run, and get smaller by it', () => {
    const water = after(0.6, dry, one(0, 0.8, 0.17))
    expect(water.drops.length).toBeGreaterThan(3)
    expect(water.drops[0]!.r).toBeLessThan(0.17)
  })
  it('are one when they meet, of as much water', () => {
    const water = one(0, 0, 0.05)
    water.drops.push({ ...water.drops[0]!, x: 0.05, r: 0.04, still: 0 })
    water.step(1 / 60, dry)
    expect(water.drops).toHaveLength(1)
    expect(water.drops[0]!.r ** 3).toBeCloseTo(0.05 ** 3 + 0.04 ** 3, 6)
  })
  it('are never more than the graphics card is given room for', () => {
    const water = after(20, { ...fast, rate: 150 }), to = new Float32Array(MOST_DROPS * DROP_FLOATS)
    expect(water.write(to)).toBeLessThanOrEqual(MOST_DROPS)
    expect(to.every(Number.isFinite)).toBe(true)
  })
})

it('begins and ends over a few seconds, and leaves the camera as it was', () => {
  const rain = new RainOnLens(), axes = [[1, 0, 0], [0, 0, 1], [0, -1, 0]] as [[number, number, number], [number, number, number], [number, number, number]]
  let t = 0
  const go = (seconds: number, rate: number, own = rate) => { for (const to = t + seconds; t < to; t += 1 / 30) rain.step(1 / 30, { rate, own, wind: [3, 0] }, { x: 0, y: 15 * t, alt: 100 }, axes, true, 16 / 9) }
  go(1, 0)
  expect([rain.count, rain.streaks, rain.gray]).toEqual([0, 0, 0])
  go(0.3, 40)
  expect(rain.rate).toBeLessThan(20)
  go(15, 40)
  expect(rain.rate).toBe(40)
  expect(rain.count).toBeGreaterThan(20)
  expect(rain.streaks).toBeGreaterThan(1000)
  expect(rain.gray).toBeGreaterThan(0.99)
  // the map's rain falls on it as hard, and leaves it the map's sky and light
  go(30, 40, 0)
  expect(rain.streaks).toBeGreaterThan(1000)
  expect(rain.gray).toBe(0)
  go(90, 0)
  expect([rain.count, rain.streaks, rain.gray]).toEqual([0, 0, 0])
})

it('falls in the clouds too, out of a gray sky, and not over them', () => {
  const rain = { rate: 2.6, own: 0, wind: [3, 0] as const }, at = (alt: number, clear = false) => rainIn(rain, alt, 280, clear)
  // under them the sky is the map's
  expect(at(100)).toEqual(rain)
  // a hill that stands out of the sheet they are drawn as
  for (const alt of [454, 2000]) expect(at(alt)).toEqual({ ...rain, own: 6 })
  // without rain they are only what is drawn of them
  expect(rainIn({ ...rain, rate: 0 }, 454, 280, false).own).toBe(0)
  expect(at(2400)).toEqual({ ...rain, rate: 0 })
  // with Clouds off there are none to be in
  expect(at(454, true)).toEqual(rain)
})

it('is as hard as the map has it: the radar’s, and the forecast’s where no radar sees', () => {
  const field = { grid: { ...nothing.grid, left: 0.4, top: 0.4, step: 0.1, size: 2 }, rows: Array.from({ length: 4 }, () => ({ ...nothing.rows[0]!, rain: 2, minutes: 15 })) }
  expect(rainAt(undefined, 0.45, 0.45)).toBe(0)
  expect(rainAt({ radar: { at: () => 40 }, field }, 0.45, 0.45)).toBeCloseTo(11.5, 0)
  // a radar that sees no rain is right about it
  expect(rainAt({ radar: { at: () => 0 }, field }, 0.45, 0.45)).toBe(0)
  expect(rainAt({ radar: { at: () => undefined }, field }, 0.45, 0.45)).toBe(8)
  expect(rainAt({ radar: undefined, field }, 0.9, 0.9)).toBe(0)
})

it('has its colors on a map that is tilted by up to 20 degrees, a globe too', () => {
  for (const turned of [0, 0.5, 1]) {
    const colors = (tilt: number) => rainSeen(tilt, turned).colors
    expect([0, 15, 20].map(colors)).toEqual([1, 1, 1])
    expect(colors(25)).toBeCloseTo(0.5)
    expect([30, 60, 85].map(colors)).toEqual([0, 0, 0])
  }
  expect([rainSeen(0), rainSeen(45), rainSeen(45, 1)].map((r) => r.falls)).toEqual([false, true, false])
})
