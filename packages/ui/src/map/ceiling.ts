/**
 * How high the clouds are: the cloud ceiling of NOAA's GFS model, from the files the wind is from (wind.ts), in meters above the
 * sea. Open-Meteo's forecast has a daily limit and no cloud base, and is asked only for where the model has no ceiling.
 */
import type { GribField } from '@tgcs/core/weather/grib2.ts'
import { MercatorCoordinate } from 'maplibre-gl'
import { DEFAULT_BASE } from './weather.ts'
import { isWorld } from './wind.ts'

/** `heights` of the ceiling, NaN where there is none; `ground` is the model's own. Both above the sea, from pole to pole. */
export interface CeilingMap { width: number; height: number; west: number; heights: Float32Array; ground: Float32Array }
/** what the model writes where there is no ceiling, or a little less by its packing */
const NONE = 19_990

export function ceilingOf(ceiling: GribField, ground: GribField): CeilingMap {
  const { width, height, west } = ceiling
  if (ground.width !== width || ground.height !== height || ground.west !== west || !isWorld(ceiling)) throw new RangeError('this ceiling is not of the whole world')
  return { width, height, west, heights: ceiling.values.map((h) => (h < NONE ? h : NaN)), ground: ground.values }
}

/** The clouds over a place: how high over the ground, and that ground. Of the nearest of the model's places that has a ceiling, itself or one beside it. */
export function ceilingAt({ width, height, west, heights, ground }: CeilingMap, lat: number, lng: number): { base: number | undefined; ground: number } {
  const x = ((((lng - west) % 360) + 360) % 360) / 360 * width, y = (90 - Math.max(-90, Math.min(90, lat))) / 180 * (height - 1)
  const column = Math.round(x), row = Math.round(y), place = (i: number, j: number) => j * width + (i + width) % width
  const here = Math.max(0, ground[place(column, row)]!)
  let nearest = Infinity, top = NaN
  for (let j = Math.max(0, row - 1); j <= Math.min(height - 1, row + 1); j++) for (let i = column - 1; i <= column + 1; i++) {
    const h = heights[place(i, j)]!, off = Math.hypot(i - x, j - y)
    if (h > 0 && off < nearest) { nearest = off; top = h }
  }
  return { base: Number.isFinite(top) ? Math.max(100, top - here) : undefined, ground: here }
}

/**
 * The ground around a place, some 28 km of it as a cell of the model is, half of it higher and half lower; undefined while it
 * isn't known. The model's own ground is up to a hundred meters off: low clouds over it lay in the real one.
 */
export function landAround(lat: number, lng: number, ground: (p: { lat: number; lng: number }) => number | undefined): number | undefined {
  const heights = Array.from({ length: 25 }, (_, i) => ground({ lat: lat + (i % 5 - 2) * 0.05, lng: lng + (Math.floor(i / 5) - 2) * 0.05 / Math.cos(lat * Math.PI / 180) }))
  const known = heights.filter((h) => h !== undefined).sort((a, b) => a - b)
  return known.length > 12 ? Math.max(0, known[known.length >> 1]!) : undefined
}

export interface CloudHeight { base: number; ground: number }
/** the clouds keep the height of a place until they are wanted for one so far from it, m */
const HOLD = 20_000
/** the clouds are as high as over the vehicle on any map that is no further from it than this, m */
const NEAR = 250_000
interface Point { x: number; y: number }
/** m between two places of Mercator's plane, the shorter way round the world */
const between = (a: Point, b: Point): number =>
  Math.hypot(a.x - b.x - Math.round(a.x - b.x), a.y - b.y) * 40_075_017 * Math.cos(new MercatorCoordinate(a.x, a.y).toLngLat().lat * Math.PI / 180)
/** Where the height of the clouds is taken: at the vehicle, so that they stay as high as it has them while the map is moved away from it. */
export const placeOf = (middle: Point, vehicle: Point | undefined): Point => (vehicle && between(vehicle, middle) < NEAR ? vehicle : middle)

/**
 * The height of the clouds as the place it is for moves (placeOf). It is taken at a place and kept until that is well away from it,
 * or there is newer data: by the cell it is in, a vehicle circling at the edge of two had the clouds go up and down.
 */
export class HeldHeight {
  #at: { x: number; y: number; land: number | undefined; ceiling: unknown; field: unknown; value: CloudHeight } | undefined
  /** `land` is the real ground around a place: undefined while it isn't known */
  at(x: number, y: number, ceiling: CeilingMap | undefined, field: object | undefined, row: () => CloudHeight | undefined, land: (lat: number, lng: number) => number | undefined): CloudHeight {
    const last = this.#at, { lat, lng } = new MercatorCoordinate(x, y).toLngLat()
    const off = last ? between({ x, y }, last) : Infinity
    const had = off < HOLD ? last : undefined, place = had ? new MercatorCoordinate(had.x, had.y).toLngLat() : { lat, lng }
    const real = land(place.lat, place.lng)
    if (had && had.ceiling === ceiling && had.field === field && had.land === real) return had.value
    const model = ceiling && ceilingAt(ceiling, place.lat, place.lng), other = model?.base === undefined ? row() : undefined
    const value = { base: model?.base ?? other?.base ?? DEFAULT_BASE, ground: Math.max(0, model?.ground ?? other?.ground ?? 0, real ?? 0) }
    this.#at = { x: had?.x ?? x, y: had?.y ?? y, land: real, ceiling, field, value }
    return value
  }
}
/** The height of the clouds over the vehicle, one for the maps and the simulated vehicles' cameras: two that began at other places had them at two heights. */
export const overVehicle = new HeldHeight()
/** the clouds wait so long for their height, ms */
export const HEIGHT_WAIT = 8000
