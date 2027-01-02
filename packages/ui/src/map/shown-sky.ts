/** The weather's clouds as the map last showed them. The simulated vehicles' cameras have those of their own place, in the same form (sitl/camera/sky.ts). */
import { create } from 'zustand'
import type { Tiers } from './cloud-map.ts'
import type { ModelCloud } from './model-cloud.ts'
import { rainOf } from './radar.ts'
import type { RainMap } from './rain-map.ts'
import { nearest, type Field } from './weather.ts'

export interface ShownSky {
  tiers: Tiers
  /** the forecast's cloud, 0..1, for where no satellite sees */
  forecast: { left: number; top: number; step: number; size: number; cloud: Float32Array } | undefined
  /** and the model's, of all the world */
  model?: ModelCloud | undefined
  /** no satellite answered: it is all the forecast's */
  alone: boolean
  /** how high the clouds are over the ground and over the sea, m */
  low: number; base: number
}
export const useShownSky = create<{ sky: ShownSky | undefined }>(() => ({ sky: undefined }))

/** Its rain, while a map shows it: what radars measured, and the forecast's for where none covers a place. */
export interface ShownRain { radar: Pick<RainMap, 'at'> | undefined; field: Field | undefined }
export const useShownRain = create<{ rain: ShownRain | undefined }>(() => ({ rain: undefined }))
const rains: ShownRain[] = []
/** A map shows this rain, until what it returns is called: then it is again that of another map that still shows its own. */
export function showRain(rain: ShownRain): () => void {
  rains.push(rain)
  useShownRain.setState({ rain })
  return () => {
    rains.splice(rains.indexOf(rain), 1)
    useShownRain.setState({ rain: rains.at(-1) })
  }
}
/** How hard it rains at a place by that, in mm/h. */
export function rainAt(rain: ShownRain | undefined, x: number, y: number): number {
  const dbz = rain?.radar?.at(x, y)
  if (dbz !== undefined) return rainOf(dbz)
  const forecast = rain?.field && nearest(rain.field, x, y)
  return forecast ? (forecast.rain * 60) / forecast.minutes : 0
}
