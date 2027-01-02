/** The ground round the poles, which no imagery has: the colors of the imagery's end, evened out towards the pole. */
import { expect, it } from 'vitest'
import { capOf, IN } from '../src/map/poles.ts'

it('meets the imagery in its own colors, and is one color at the pole', () => {
  // half of it is sea, half of it ice
  const ROUND = 64, edge = Float32Array.from({ length: ROUND * 3 }, (_, i) => (Math.floor(i / 3) < ROUND / 2 ? 40 : 240)), cap = capOf(edge)
  const row = (k: number) => Array.from({ length: ROUND }, (_, x) => cap[(k * ROUND + x) * 4]!), wide = (k: number) => Math.max(...row(k)) - Math.min(...row(k))
  expect(row(0)).toEqual(Array.from({ length: ROUND }, (_, x) => edge[x * 3]))
  expect(new Set(row(IN - 1))).toEqual(new Set([140]))
  // evener with every step in, and without a seam where the map's two ends meet
  for (let k = 1; k < IN; k++) expect(wide(k)).toBeLessThanOrEqual(wide(k - 1))
  const step = (k: number) => Math.max(...row(k).map((v, x, all) => Math.abs(v - all[(x + 1) % ROUND]!)))
  expect(step(8)).toBeLessThan(40)
})
