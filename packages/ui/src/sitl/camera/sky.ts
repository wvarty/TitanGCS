/**
 * The weather over the simulated vehicles, for their cameras: the clouds and the rain of their own place. The map has those of what
 * it shows, and a camera that had the map's got other ones as the globe was turned.
 */
import { within } from '@tgcs/core/util/time.ts'
import { HEIGHT_WAIT, landAround, overVehicle, type CeilingMap } from '../../map/ceiling.ts'
import type { Tiers } from '../../map/cloud-map.ts'
import { groundOf } from '../../map/heights.ts'
import type { ModelCloud } from '../../map/model-cloud.ts'
import { echoAt, OLDEST, type Radar } from '../../map/radar.ts'
import { rainAt, type ShownSky } from '../../map/shown-sky.ts'
import { localArea, nearest, PICTURE, regionArea, serves, weatherGrid, worldArea, type Field, type Grid } from '../../map/weather.ts'
import { forecastOf, radarOf, satelliteOf } from '../../map/weather-source.ts'
import { ceilingNow, cloudNow } from '../../map/wind-source.ts'

interface Place { x: number; y: number }
const areas: Record<keyof Tiers, (x: number, y: number) => Grid> = { local: localArea, region: regionArea, world: worldArea }
/** a picture of the same place that couldn't be had again does for so long, in ms */
const OLD = 30 * 60_000

/** One who says where the vehicles are now and then, some times a minute or more: what was fetched is shared with the maps. */
export class SkyOver {
  sky: ShownSky | undefined
  readonly #changed: () => void
  readonly #has: Partial<Record<keyof Tiers, { grid: Grid; at: number; of: NonNullable<Tiers[keyof Tiers]> }>> = {}
  #place: Place | undefined
  #field: Field | undefined
  #model: ModelCloud | undefined
  #ceiling: CeilingMap | undefined
  #radar: Radar | undefined
  #alone = false
  #busy = false
  constructor(changed: () => void) { this.#changed = changed }

  /** `clouds`, `rain`: which of them the cameras have. */
  at(place: Place, clouds: boolean, rain: boolean): void {
    this.#place = place
    if (!clouds) this.sky = undefined
    if (!rain) this.#radar = undefined
    if (this.#busy || !(clouds || rain)) return
    this.#busy = true
    void this.#load(place, clouds, rain).finally(() => { this.#busy = false })
  }
  /** How hard it rains at a place, in mm/h. */
  rain({ x, y }: Place): number {
    const radar = this.#radar
    return rainAt({ radar: radar && { at: (x, y) => echoAt(radar, x, y) }, field: this.#field }, x, y)
  }
  async #load({ x, y }: Place, clouds: boolean, rain: boolean): Promise<void> {
    this.#field = await forecastOf(weatherGrid(x, y, 0)).catch(() => undefined) ?? this.#field
    if (rain) {
      const radar = await radarOf(localArea(x, y)).catch(() => undefined) ?? this.#radar
      this.#radar = radar && Date.now() - radar.time < OLDEST ? radar : undefined
    }
    if (!clouds) return
    this.#ceiling = await within(ceilingNow(), HEIGHT_WAIT) ?? this.#ceiling
    for (const tier of ['local', 'region', 'world'] as const) {
      const had = this.#has[tier], wanted = areas[tier](x, y)
      // the area it has does until they leave it: between two of them it would go from one to the other and back
      const grid = had && serves(had.grid, x, y, wanted.step / 2, PICTURE) ? had.grid : wanted
      const of = await satelliteOf(grid).catch(() => undefined)
      if (of) this.#has[tier] = { grid, at: Date.now(), of }
      else if (had && Date.now() - had.at > OLD) delete this.#has[tier]
      if (tier === 'world') this.#alone = !Object.keys(this.#has).length
      if (tier === 'local') this.#model = await cloudNow() ?? this.#model
      this.#show()
    }
  }
  #show(): void {
    const { local, region, world } = this.#has, { x, y } = this.#place!, field = this.#field, was = this.sky
    if (!local && !region && !world && !this.#alone) return
    const { base, ground } = overVehicle.at(x, y, this.#ceiling, field, () => field && nearest(field, x, y), (lat, lng) => landAround(lat, lng, groundOf))
    const tiers = { local: local?.of, region: region?.of, world: world?.of }
    if (was && was.tiers.local === tiers.local && was.tiers.region === tiers.region && was.tiers.world === tiers.world && was.model === this.#model && was.alone === this.#alone && was.low === base && was.base === ground + base) return
    this.sky = {
      tiers, model: this.#model, alone: this.#alone, low: base, base: ground + base,
      forecast: field && { left: field.grid.left, top: field.grid.top, step: field.grid.step, size: field.grid.size, cloud: Float32Array.from(field.rows, (r) => r.cloud / 100) },
    }
    this.#changed()
  }
}
