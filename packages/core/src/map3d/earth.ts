/**
 * Where a place is on the screen, on a flat map and on a globe. Places are in the map's own coordinates, Mercator's: 0 to 1 east and
 * south, and heights in the same measure. A globe turns into the flat map on the way in, and for a while each place is between the two.
 */
import { latOfY, MAX_LATITUDE, mercatorY } from '../util/mercator.ts'
import { multiply, through, type Mat4 } from './matrix.ts'

type V3 = readonly [number, number, number]
const TURN = 2 * Math.PI
const dot = (a: V3, b: V3): number => a[0] * b[0] + a[1] * b[1] + a[2] * b[2]
const mix = (a: number, b: number, t: number): number => a + (b - a) * t
/** A place on a globe of radius 1, with the north pole up and Greenwich ahead: its way up, east and north, and how long the map's own measure is there. */
function spotOf(x: number, y: number): { up: V3; east: V3; north: V3; unit: number } {
  const a = x * TURN + Math.PI, t = Math.exp(Math.PI - y * TURN), sy = (t * t - 1) / (t * t + 1), cy = (2 * t) / (t * t + 1), sx = Math.sin(a), cx = Math.cos(a)
  return { up: [sx * cy, sy, cx * cy], east: [cx, 0, -sx], north: [-sx * sy, cy, -cx * sy], unit: TURN * cy }
}
/** Mercator's map ends at 85 degrees: what is laid over a globe goes on past its end by so much, and comes to the pole in it (weather-shaders.ts). */
export const POLAR = 0.04
/** How far east or west, and north or south, a globe is seen from over the place at `y`, in its map's own measure, the poles as POLAR has them; `high` in the Earth's radii. */
export function horizonFrom(y: number, high: number): [across: number, along: number] {
  const lat = latOfY(y), off = Math.acos(1 / (1 + Math.max(0, high))), out = off * 180 / Math.PI, edge = (l: number) => (Math.abs(l) < MAX_LATITUDE ? mercatorY(l) : l > 0 ? -POLAR : 1 + POLAR)
  const wide = Math.sin(off) / Math.cos(lat * Math.PI / 180)
  // over a pole all the ways east are seen
  return [Math.abs(lat) + out >= 90 || wide >= 1 ? 0.5 : Math.asin(wide) / TURN, Math.max(y - edge(lat + out), edge(lat - out) - y)]
}
/**
 * `flat`: from the map's own coordinates to the screen's; `round`: from the globe's, of radius 1; `turned`: how much of the globe there
 * is, 0 to 1; `facing`: the plane before which the globe's near side is.
 */
export class Earth {
  readonly flat: Mat4
  readonly round: Mat4 | undefined
  readonly turned: number
  readonly facing: readonly number[]
  constructor(flat: Mat4, globe?: { round: Mat4; turned: number; facing: readonly number[] }) {
    this.flat = flat
    this.round = globe && globe.turned > 0 ? globe.round : undefined
    this.turned = this.round ? globe!.turned : 0
    this.facing = globe?.facing ?? [0, 0, 0, 1]
  }
  /** The map's matrix as it is about a place: on a globe, of the plane that touches it there. */
  near(x: number, y: number): Mat4 {
    if (!this.round) return this.flat
    const { up, east, north, unit: k } = spotOf(x, y)
    const there = multiply(this.round, [
      k * east[0], k * east[1], k * east[2], 0, -k * north[0], -k * north[1], -k * north[2], 0, k * up[0], k * up[1], k * up[2], 0,
      up[0] - k * (x * east[0] - y * north[0]), up[1] - k * (x * east[1] - y * north[1]), up[2] - k * (x * east[2] - y * north[2]), 1,
    ])
    return this.turned >= 1 ? there : there.map((v, i) => mix(this.flat[i]!, v, this.turned))
  }
  /** Where a place is on the screen: x, y, z and w. */
  through(x: number, y: number, z: number): [number, number, number, number] {
    const flat = through(this.flat, x, y, z)
    if (!this.round) return flat
    const { up, unit } = spotOf(x, y), high = 1 + z * unit
    return through(this.round, up[0] * high, up[1] * high, up[2] * high).map((v, i) => mix(flat[i]!, v, this.turned)) as [number, number, number, number]
  }
  /** Whether a place is on the globe's far side. */
  behind(x: number, y: number): boolean {
    if (!this.round) return false
    const { up } = spotOf(x, y)
    return up[0] * this.facing[0]! + up[1] * this.facing[1]! + up[2] * this.facing[2]! + this.facing[3]! < 0
  }
  /** Places as they are seen from an anchor, for the matrix that is right there (near): with them a long line goes round the globe. */
  from(ax: number, ay: number): (x: number, y: number, z: number) => [number, number, number] {
    if (!this.round) return (x, y, z) => [x - ax, y - ay, z]
    const a = spotOf(ax, ay), t = this.turned
    return (x, y, z) => {
      const { up, unit } = spotOf(x, y), high = 1 + z * unit, d: V3 = [up[0] * high - a.up[0], up[1] * high - a.up[1], up[2] * high - a.up[2]]
      return [mix(x - ax, dot(d, a.east) / a.unit, t), mix(y - ay, -dot(d, a.north) / a.unit, t), mix(z, dot(d, a.up) / a.unit, t)]
    }
  }
}
