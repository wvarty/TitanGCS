/**
 * How much of the sky is cloud all over the world, by NOAA's GFS model, from the files the wind is from (wind.ts): for where no
 * satellite sees, the poles above all. Open-Meteo's forecast is asked for a few places of a view only, and is refused after so many.
 */
import type { GribField } from '@tgcs/core/weather/grib2.ts'
import { isWorld } from './wind.ts'

/** `cloud` from 0 to 255, from pole to pole; `west` is the longitude of the first column */
export interface ModelCloud { width: number; height: number; west: number; cloud: Uint8Array<ArrayBuffer> }

/** `total`: in percent */
export function modelCloudOf(total: GribField): ModelCloud {
  if (!isWorld(total)) throw new RangeError('this cloud is not of the whole world')
  const { width, height, west, values } = total
  return { width, height, west, cloud: Uint8Array.from(values, (v) => Math.round(Math.min(100, Math.max(0, v)) * 2.55)) }
}
/** What a shader lays it by: the middle of a plane at x and y of Mercator's world, 1 of which is `unit` of it, and how far round the first column is. */
export const modelAt = ({ width, west }: ModelCloud, x: number, y: number, unit: number): [number, number, number, number] => [x, y, unit, 0.5 + west / 360 - 0.5 / width]
