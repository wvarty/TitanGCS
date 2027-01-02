/** Places on a globe and on the flat map it turns into (map3d/earth.ts). */
import { describe, expect, it } from 'vitest'
import { Earth, horizonFrom, POLAR } from '../../src/map3d/earth.ts'
import { through, type Mat4 } from '../../src/map3d/matrix.ts'
import { mercatorY } from '../../src/util/mercator.ts'

const none: Mat4 = [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1], flat: Mat4 = [3, 0, 0, 0, 0, -2, 0, 0, 0, 0, 1, 0, -1, 1, 0, 4]
const globe = (turned: number) => new Earth(flat, { round: none, turned, facing: [0, 0, 1, 0] })
const close = (a: readonly number[], b: readonly number[], digits = 9) => { a.forEach((v, i) => { expect(v).toBeCloseTo(b[i]!, digits) }) }

describe('a globe', () => {
  it('has places where they are on a ball', () => {
    // Greenwich on the equator is ahead, 90 degrees east to the right, and the north up
    close(globe(1).through(0.5, 0.5, 0), [0, 0, 1, 1])
    close(globe(1).through(0.75, 0.5, 0), [1, 0, 0, 1])
    expect(globe(1).through(0.5, 0, 0)[1]).toBeGreaterThan(0.99)
    // a height is as high as on the flat map: the Earth's way round at the equator is 1
    close(globe(1).through(0.5, 0.5, 1 / (2 * Math.PI)), [0, 0, 2, 1])
  })
  it('hides its far side', () => {
    expect(globe(1).behind(0.5, 0.5)).toBe(false)
    expect(globe(1).behind(0, 0.5)).toBe(true)
    expect(globe(0).behind(0, 0.5)).toBe(false)
  })
  it.each([0, 0.4, 1])('has one matrix about a place that puts what is by it where it is, %s round', (turned) => {
    const e = globe(turned), x = 0.53, y = 0.36, d = 1e-6
    close(through(e.near(x, y), x, y, 0), e.through(x, y, 0))
    close(through(e.near(x, y), x + d, y - d, d), e.through(x + d, y - d, d))
  })
  it('has a long line go round it', () => {
    const e = globe(1), [ax, ay] = [0.5, 0.4], at = e.from(ax, ay)(0.7, 0.55, 0.001)
    close(through(e.near(ax, ay), ax + at[0], ay + at[1], at[2]), e.through(0.7, 0.55, 0.001))
  })
  it('is seen as far as its horizon', () => {
    // from one radius up, 60 degrees each way at the equator
    const [across, along] = horizonFrom(0.5, 1)
    expect(across).toBeCloseTo(1 / 6)
    expect(0.5 - along).toBeCloseTo(mercatorY(60))
    expect(horizonFrom(0.5, 0)).toEqual([0, 0])
    // over the pole all the ways east, and past the map's end to the pole itself: the clouds and the wind had a hole there
    const north = mercatorY(70)
    expect(horizonFrom(north, 1)[0]).toBe(0.5)
    expect(north - horizonFrom(north, 1)[1]).toBeCloseTo(-POLAR)
    expect(1 - north + horizonFrom(1 - north, 1)[1]).toBeGreaterThanOrEqual(1 + POLAR)
    expect(horizonFrom(0.5, 1e6)[1]).toBeCloseTo(0.5 + POLAR)
  })
  it('is the flat map once it has turned into it', () => {
    const e = globe(0)
    expect(e.near(0.2, 0.3)).toBe(flat)
    expect(e.from(0.2, 0.3)(0.5, 0.5, 0.1)).toEqual([0.3, 0.2, 0.1])
    close(e.through(0.5, 0.5, 0), through(flat, 0.5, 0.5, 0))
  })
})
