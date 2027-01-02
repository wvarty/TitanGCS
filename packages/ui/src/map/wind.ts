import { smoothstep } from '@tgcs/core/util/math.ts'
import type { GribField } from '@tgcs/core/weather/grib2.ts'

/**
 * The wind of NOAA's GFS model, all of the world at one height, from its files on Amazon's Open Data
 * (https://registry.opendata.aws/noaa-gfs-bdp-pds/): in the public domain, without a key or a quota. There is a new run every six
 * hours. An index beside each file says where in it a field is, and only that piece is fetched.
 */
export const GFS = 'https://noaa-gfs-bdp-pds.s3.amazonaws.com'
const HOUR = 3_600_000, RUN = 6 * HOUR
/** the wind is that of the nearest of these times: in three hours it changes by some m/s */
export const STEP = HOUR
/** a run is there so long after its time, at the earliest */
const LATE = 3.5 * HOUR

/** `level` as the index names it; `sea` for the ones that are over the sea and not over the ground, at the standard atmosphere's height */
export interface WindHeight { height: number; level: string; sea: boolean }
export const HEIGHTS: readonly WindHeight[] = [
  { height: 10, level: '10 m above ground', sea: false },
  { height: 100, level: '100 m above ground', sea: false },
  { height: 500, level: '950 mb', sea: true },
  { height: 800, level: '925 mb', sea: true },
  { height: 1500, level: '850 mb', sea: true },
  { height: 3000, level: '700 mb', sea: true },
  { height: 5500, level: '500 mb', sea: true },
  { height: 9000, level: '300 mb', sea: true },
  { height: 12000, level: '200 mb', sea: true },
]
/** a vehicle over this many meters has the wind at 100 m and not at 10 */
const UP = 50

/**
 * Which of HEIGHTS a map shows: the setting's, or the one nearest to what its scale bar says (by the maintainer), so that a bar
 * of 5 km has the wind some 5 km up. `was` is the one it has.
 */
export function heightFor(setting: string, bar: number, vehicle: number, was?: number): number {
  const fixed = HEIGHTS.findIndex((h) => String(h.height) === setting)
  if (fixed >= 0) return fixed
  const off = (i: number) => Math.abs(Math.log(HEIGHTS[i]!.height / bar))
  const at = HEIGHTS.reduce((best, _, i) => (off(i) < off(best) ? i : best), 0)
  return at === 0 && vehicle > (was === 1 ? UP - 5 : UP) ? 1 : at
}

/** the wind's color from so many m/s: gray, green, yellow, red; and how much lighter than that it is drawn */
export const WIND_COLORS = [[0, .72, .72, .72], [7, .04, .94, .72], [14, 1, .78, .18], [24, 1, .25, .23]] as const, WIND_LIGHTER = 0.35
/** The color a wind of so many m/s has on the map, for what is said of it beside the map. */
export function windColor(speed: number): string {
  const color = [1, 2, 3].map((part) => {
    const c = WIND_COLORS.reduce((was, stop, i) => (i ? was + (stop[part]! - was) * smoothstep(WIND_COLORS[i - 1]![0], stop[0], speed) : stop[part]!), 0)
    return Math.round((c + (1 - c) * WIND_LIGHTER) * 255)
  })
  return `rgb(${color.join(' ')})`
}

/** The time nearest to now that there is wind for. */
export const timeFor = (now: number): number => Math.round(now / STEP) * STEP

/** The files that have the wind of a time, the newest run's first. */
export function filesFor(time: number, now: number): string[] {
  const newest = Math.floor(Math.min(now - LATE, time) / RUN) * RUN
  return Array.from({ length: 4 }, (_, i) => {
    const run = newest - i * RUN, [day, hour] = new Date(run).toISOString().split('T'), hh = hour!.slice(0, 2)
    return `${GFS}/gfs.${day!.replaceAll('-', '')}/${hh}/atmos/gfs.t${hh}z.pgrb2.0p25.f${String((time - run) / HOUR).padStart(3, '0')}`
  })
}

/** Where in a file the wind of a level is, eastward and northward one after the other; nothing if the index isn't as expected. */
export function pieceOf(index: string, level: string): [from: number, to: number] | undefined {
  const lines = index.split('\n').map((l) => l.split(':')), at = lines.findIndex((l) => l[3] === 'UGRD' && l[4] === level), next = lines[at + 1]
  if (at < 0 || next?.[3] !== 'VGRD' || next[4] !== level) return
  const from = Number(lines[at]![1]), to = Number(lines[at + 2]?.[1] || NaN) - 1
  return Number.isSafeInteger(from) && Number.isSafeInteger(to) && to > from && to - from < 8e6 ? [from, to] : undefined
}

/** Where in a file the forecast of one thing at a time is, and not its mean over some hours. */
export function fieldIn(index: string, name: string, level: string): [from: number, to: number] | undefined {
  const lines = index.split('\n').map((l) => l.split(':')), at = lines.findIndex((l) => l[3] === name && l[4] === level && !l[5]?.includes('ave'))
  const from = Number(lines[at]?.[1] || NaN), to = Number(lines[at + 1]?.[1] || NaN) - 1
  return Number.isSafeInteger(from) && Number.isSafeInteger(to) && to > from && to - from < 8e6 ? [from, to] : undefined
}

const floats = new Float32Array(1), bits = new Uint32Array(floats.buffer)
/** A number as a texture's half float has it; what is under a 16 000th is nothing. */
export function half(value: number): number {
  floats[0] = value
  const b = bits[0]!, e = ((b >>> 23) & 255) - 112
  return e <= 0 ? 0 : ((b >>> 16) & 0x8000) | (e >= 31 ? 0x7bff : (e << 10) | ((b >>> 13) & 1023))
}

/** Whether a field is of the whole world, from pole to pole. */
export const isWorld = ({ width, height, step, north }: GribField): boolean => north === 90 && Math.abs(width * step - 360) <= step / 2 && Math.abs((height - 1) * step - 180) <= step / 2

/** `west` is the longitude of the first column; the rows go from pole to pole */
export interface WindMap { width: number; height: number; west: number; pixels: Uint16Array }
/** The wind as a picture, east and south in m/s as half floats. The places stay the model's own: to lay it on Mercator's plane first would blur it. */
export function pictureOf(east: GribField, north: GribField): WindMap {
  const { width, height, west } = east, pixels = new Uint16Array(width * height * 2)
  if (north.width !== width || north.height !== height || !isWorld(east)) throw new RangeError('this wind is not of the whole world')
  for (let i = 0; i < width * height; i++) {
    pixels[i * 2] = half(east.values[i]!)
    pixels[i * 2 + 1] = half(-north.values[i]!)
  }
  return { width, height, west, pixels }
}

/** What `half` made of a number. */
const whole = (h: number): number => (h & 0x7fff ? (h & 0x8000 ? -1 : 1) * (1 + (h & 1023) / 1024) * 2 ** (((h >> 10) & 31) - 15) : 0)
/** The wind at a place, between the model's own four around it as the particles have it: in m/s, and the degrees it comes from. */
export function windIn({ width, height, west, pixels }: WindMap, lat: number, lng: number): { speed: number; from: number } {
  const x = ((((lng - west) % 360) + 360) % 360) / 360 * width, y = (90 - Math.max(-90, Math.min(90, lat))) / 180 * (height - 1)
  const left = Math.floor(x), top = Math.min(height - 2, Math.floor(y)), a = x - left, b = y - top
  const mix = (part: number) => {
    const at = (i: number, j: number) => whole(pixels[((top + j) * width + (left + i) % width) * 2 + part]!)
    return (at(0, 0) * (1 - a) + at(1, 0) * a) * (1 - b) + (at(0, 1) * (1 - a) + at(1, 1) * a) * b
  }
  const east = mix(0), south = mix(1)
  return { speed: Math.hypot(east, south), from: (Math.atan2(-east, south) * 180 / Math.PI + 360) % 360 }
}
