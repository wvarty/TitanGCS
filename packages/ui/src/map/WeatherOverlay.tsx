import { MercatorCoordinate, type CustomLayerInterface, type Map as GlMap } from 'maplibre-gl'
import { useEffect, useMemo, useRef, useState } from 'react'
import { within } from '@tgcs/core/util/time.ts'
import { useSetting } from '../stores/index.ts'
import { useSteady } from '../stores/steady.ts'
import { useMap } from './MapView.tsx'
import { FORECAST, localArea, nearest, nothing, PICTURE, regionArea, serves, skyReading, weatherGrid, worldArea, type Field, type Grid } from './weather.ts'
import { groundOf, onGround } from './heights.ts'
import { HEIGHT_WAIT, HeldHeight, landAround, overVehicle, placeOf, type CeilingMap, type CloudHeight } from './ceiling.ts'
import type { ModelCloud } from './model-cloud.ts'
import { ceilingNow, cloudNow } from './wind-source.ts'
import { CloudMap, type Tiers } from './cloud-map.ts'
import { coverAt, type Satellite } from './satellite.ts'
import { FORECAST_FRESH, FORECAST_OLD, FRESH, RADAR_FRESH, forecastOf, radarOf, satelliteOf } from './weather-source.ts'
import { weatherLayer } from './weather-layer.ts'
import { OLDEST } from './radar.ts'
import { RainMap, weatherRain, type Rains } from './rain-map.ts'
import { useCloudKind } from './cloud-setting.ts'
import { useLimited } from './quality.ts'
import { weatherSky } from './clouds.ts'
import { vehiclePlace } from './weather-air.ts'
import { isGlobe } from './globe.ts'
import { useWind } from './use-wind.ts'
import { useShownRain, useShownSky } from './shown-sky.ts'
import { mapSight, repaint } from './sight.ts'

/** what is on the map, of which area and since when, and what was asked for last */
interface Shown<T> { at: number; grid?: Grid; value?: T; asked?: object | undefined }
/** what is older than this isn't shown for want of a newer one, in ms */
const OLD = 30 * 60_000

let layers = 0
/** the middle of the map in Mercator's plane, and how much of the world it shows */
function viewOf(map: GlMap): [x: number, y: number, span: number] {
  const c = MercatorCoordinate.fromLngLat(map.getCenter().wrap()), { clientWidth: w, clientHeight: h } = map.getContainer()
  return [c.x, c.y, Math.max(w, h) / (512 * 2 ** map.getZoom())]
}

const covers = (s: Satellite, x: number, y: number) => Math.abs(x - s.left - s.span / 2 - Math.round(x - s.left - s.span / 2)) < s.span / 2 && Math.abs(y - s.top - s.span / 2) < s.span / 2

/** `cloudless`: never with clouds, whatever is chosen. With Limited there are none either (quality.ts). */
export function Weather({ cloudless }: { cloudless: boolean }) {
  const limited = useLimited(), [wind] = useSetting('Weather_Wind', false), [rain] = useSetting('Weather_Rain', false), [kind] = useCloudKind()
  const clouds = !limited && kind === 'Realtime' && !cloudless
  return wind || rain || clouds ? <Conditions wind={wind} rain={rain} clouds={clouds} /> : null
}

function Conditions({ wind, rain, clouds }: { wind: boolean; rain: boolean; clouds: boolean }) {
  const map = useMap()
  const [field, setField] = useState<Field | null>()
  // what the satellites see, of each area; null when they were asked and none answered
  const [tiers, setTiers] = useState<Tiers | null>()
  const [cover, setCover] = useSteady<number | undefined>(() => undefined)
  // and the forecast of all of it, for where they see nothing
  const [model, setModel] = useState<ModelCloud>()
  // how high the clouds are: over the vehicle, or else the middle of the map
  const [near, setNear] = useSteady<CloudHeight | undefined>(() => undefined, (was, now) => was?.base === now?.base && was?.ground === now?.ground)
  const sky = useMemo(() => (tiers === undefined || (tiers && cover === undefined && !field && !model) ? undefined : skyReading(clouds, field ?? (tiers || model ? nothing : undefined), cover)), [clouds, field, tiers, cover, model])
  const cloudMap = useRef<CloudMap>(undefined)
  // the wind has a source of its own
  const active = rain || clouds, blows = useWind(map, wind)
  useEffect(() => {
    if (!active) return
    let over = false
    // What is shown stays until there is something better for the view. Zooming within what it has asks for nothing.
    const forecast: Shown<Field> = { at: 0 }, pictures = { world: { at: 0 }, region: { at: 0 }, local: { at: 0 } } as Record<keyof Tiers, Shown<Satellite>>
    let around: Shown<Field> = { at: 0 }
    const show = <T,>(shown: Shown<T>, grid: Grid, load: Promise<T | undefined>, set: (value: T | null) => void) => {
      const asked = shown.asked = {}
      void load.catch(() => undefined).then((value) => {
        if (over || shown.asked !== asked) return
        shown.asked = undefined
        // one that failed takes nothing away, unless what is there is old or of another place
        if (value === undefined && shown.value && Date.now() - shown.at < FORECAST_OLD && serves(shown.grid!, ...viewOf(map), -2)) return
        if (value !== undefined) Object.assign(shown, { at: Date.now(), grid, value })
        else Object.assign(shown, { at: 0, grid: undefined, value: undefined })
        set(value ?? null)
        cloudAbove()
      })
    }
    const held = new HeldHeight()
    let ceiling: CeilingMap | undefined, asked = false
    const cloudAbove = () => {
      const [x, y] = viewOf(map)
      const { local, region, world } = pictures
      let here: number | undefined
      for (const p of [local, region, world]) if (p.value && here === undefined && covers(p.value, x, y)) here = coverAt(p.value, x, y)
      setCover(here)
      // none are drawn until it is known how high they are, or that it isn't to be had
      if (!asked) return
      const field = around.value ?? forecast.value, v = vehiclePlace(), at = placeOf({ x, y }, v), now = (at === v ? overVehicle : held).at(at.x, at.y, ceiling, around.value, () => field && nearest(field, at.x, at.y), (lat, lng) => landAround(lat, lng, groundOf))
      setNear(now)
    }
    const lookUp = async () => {
      const load = ceilingNow()
      const got = await within(load, HEIGHT_WAIT)
      if (over) return
      asked = true
      if (got) ceiling = got
      cloudAbove()
      // one that took longer
      const late = got ?? await load
      if (over || !late || late === ceiling) return
      ceiling = late
      cloudAbove()
    }
    // The clouds are fetched for areas and not for views: first around the middle of the map, then around the vehicle, and
    // behind that the region and the world, so that they are there by the time the map is zoomed out.
    const fetchTier = async (tier: keyof Tiers, grid: Grid) => {
      const p = pictures[tier]
      const value = await satelliteOf(grid).catch(() => undefined)
      if (over) return
      if (value) Object.assign(p, { at: Date.now(), grid, value })
      else if (p.value && Date.now() - p.at > OLD) Object.assign(p, { at: 0, grid: undefined, value: undefined })
      const have = Object.fromEntries(Object.entries(pictures).map(([k, v]) => [k, v.value])) as Tiers
      if (have.local ?? have.region ?? have.world) setTiers((was) => (was && was.local === have.local && was.region === have.region && was.world === have.world ? was : have))
      else if (tier === 'world') setTiers(null)
      cloudAbove()
    }
    let building = false
    const build = async () => {
      if (building) return
      building = true
      try {
        const [x, y, span] = viewOf(map)
        const does = (p: Shown<unknown>, step: number) => p.grid && Date.now() - p.at < FRESH && serves(p.grid, x, y, step, PICTURE)
        const world = () => (pictures.world.grid && Date.now() - pictures.world.at < FRESH ? undefined : fetchTier('world', worldArea()))
        const local = async () => {
          const grid = localArea(x, y)
          if (!does(pictures.local, grid.step)) await fetchTier('local', grid)
        }
        // a globe shows far more of it than a flat map, up to its horizon
        const first = local(), far = span > (isGlobe() ? 1 / 64 : 1 / 8) ? world() : undefined
        const low = weatherGrid(x, y, 0)
        if (!(around.grid && Date.now() - around.at < FORECAST_FRESH && serves(around.grid, x, y, 0))) {
          const value = await forecastOf(low).catch(() => undefined)
          if (value) around = { at: Date.now(), grid: low, value }
          cloudAbove()
        }
        await first
        if (over) return
        const v = vehiclePlace()
        if (v) {
          // kept for when the map goes there
          if (!pictures.local.grid || !serves(pictures.local.grid, v.x, v.y, 0, PICTURE)) await Promise.allSettled([satelliteOf(localArea(v.x, v.y)), forecastOf(weatherGrid(v.x, v.y, 0))])
        }
        const region = regionArea(x, y)
        await Promise.all([does(pictures.region, region.step / 2) ? undefined : fetchTier('region', region), far ?? world(), forecastOf(weatherGrid(x, y, 1)).catch(() => undefined)])
      } finally {
        building = false
      }
    }
    const refresh = () => {
      const { clientWidth: w, clientHeight: h } = map.getContainer()
      if (!w || !h || !mapSight(map).shown()) return
      const view = viewOf(map)
      if (!(forecast.grid && Date.now() - forecast.at < FORECAST_FRESH && serves(forecast.grid, ...view, FORECAST))) {
        const grid = weatherGrid(...view)
        show(forecast, grid, forecastOf(grid), setField)
      }
      if (clouds) {
        void build()
        void lookUp()
        void cloudNow().then((got) => { if (!over && got) setModel(got) })
      }
      cloudAbove()
    }
    let timer: ReturnType<typeof setTimeout> | undefined
    const resume = () => { repaint(map); refresh() }
    const schedule = () => {
      // A following camera may end a move on every telemetry frame.
      if (timer) return
      timer = setTimeout(() => {
        timer = undefined
        refresh()
      }, 900)
    }
    map.on('moveend', schedule)
    map.on('resize', schedule)
    const known = onGround(cloudAbove)
    // as its screen is back, what had grown old meanwhile
    const off = mapSight(map).onChange((on) => { if (on) resume() })
    const poll = setInterval(() => refresh(), 10_000)
    refresh()
    return () => {
      over = true
      clearTimeout(timer)
      clearInterval(poll)
      map.off('moveend', schedule)
      map.off('resize', schedule)
      known()
      off()
    }
  }, [map, active, clouds, setCover, setNear])

  const shown = useMemo(() => sky && near && { reading: sky, low: near.base, base: near.ground + near.base }, [sky, near])
  useEffect(() => {
    if (!clouds) return
    const made = cloudMap.current = new CloudMap()
    return () => {
      weatherSky.delete(map)
      cloudMap.current = undefined
      made.dispose()
      repaint(map)
    }
  }, [map, clouds])
  useEffect(() => {
    const made = cloudMap.current
    if (!made || !shown) return
    made.set({ tiers: tiers ?? {}, field: field ?? undefined, model, alone: tiers === null })
    // the one object stays, as the layers have it
    const has = weatherSky.get(map)
    if (has) Object.assign(has, shown, { rain })
    else weatherSky.set(map, { ...shown, clouds: made, rain })
    useShownSky.setState({ sky: {
      tiers: tiers ?? {}, model, alone: tiers === null, low: shown.low, base: shown.base,
      forecast: field ? { left: field.grid.left, top: field.grid.top, step: field.grid.step, size: field.grid.size, cloud: Float32Array.from(field.rows, (r) => r.cloud / 100) } : undefined,
    } })
    repaint(map)
  }, [map, clouds, shown, tiers, field, model, rain])

  const radar = useRadar(map, rain)
  useEffect(() => {
    if (!rain) return
    const mine = { radar, field: field ?? undefined }
    useShownRain.setState({ rain: mine })
    // another map may show its own by now
    return () => useShownRain.setState((s) => (s.rain === mine ? { rain: undefined } : s))
  }, [rain, radar, field])
  const seen = clouds && shown !== undefined
  const under = field ?? (tiers || model ? nothing : undefined), wet = field ?? (radar ? nothing : undefined)
  useLayer(map, 'shadows', useMemo(() => (seen && under ? (id) => {
    const sky = weatherSky.get(map)
    return sky && weatherLayer(map, id, under, { sky })
  } : undefined), [map, seen, under]))
  useLayer(map, 'rain', useMemo(() => (rain && wet ? (id) => weatherLayer(map, id, wet, { radar }) : undefined), [map, rain, wet, radar]))

  // Nothing is written on the map, by the maintainer: that corner is ADS-B's. The sources are named in Map Settings.
  const has = [blows && 'wind', active && field && 'forecast', active && clouds && tiers && 'satellites', active && radar && 'radar'].filter(Boolean).join(' ')
  useEffect(() => {
    const { dataset } = map.getContainer()
    dataset['weather'] = has
    return () => { delete dataset['weather'] }
  }, [map, has])
  return null
}

/** A layer of the weather, while there is one to make. clouds.ts has each in its place. */
function useLayer(map: GlMap, name: string, make: ((id: string) => CustomLayerInterface | undefined) | undefined): void {
  const has = useRef<string>(undefined), on = make !== undefined
  useEffect(() => {
    const id = `${name}-${++layers}`, made = make?.(id), old = has.current
    if (!made) return
    // the new one is there before the old one goes: its programs are kept then
    map.addLayer(made, old && map.getLayer(old) ? old : undefined)
    has.current = id
    if (old && map.getLayer(old)) map.removeLayer(old)
    repaint(map)
  }, [map, name, make])
  useEffect(() => () => {
    if (has.current && map.getLayer(has.current)) map.removeLayer(has.current)
    has.current = undefined
  }, [map, on])
}

/** The rain radar of the map while it is asked for. */
function useRadar(map: GlMap, on: boolean) {
  const [radar, setRadar] = useState<RainMap>()
  useEffect(() => {
    if (!on) return
    const made = new RainMap(), have: Rains = {}
    let over = false, busy = false, timer: ReturnType<typeof setTimeout> | undefined
    // the area it has does until the map leaves it: between two of them it would go from one to the other and back
    const areas: Partial<Record<keyof Rains, Grid>> = {}
    const kept = (tier: 'local' | 'region', grid: Grid, x: number, y: number) => {
      const had = areas[tier]
      return (areas[tier] = had && serves(had, x, y, grid.step / 2, PICTURE) ? had : grid)
    }
    const put = async (tier: keyof Rains, grid: Grid) => {
      const value = await radarOf(grid).catch(() => undefined)
      if (over) return
      if (value) have[tier] = value
      // rain moves: what is old is taken away and not shown as if it were now
      for (const t of ['world', 'region', 'local'] as const) if (have[t] && Date.now() - have[t].time > OLDEST) delete have[t]
      made.set(have)
      if (have.local ?? have.region ?? have.world) { weatherRain.set(map, made); setRadar(made) } else { weatherRain.delete(map); setRadar(undefined) }
      repaint(map)
    }
    const refresh = async () => {
      if (busy || !mapSight(map).shown() || !map.getContainer().clientWidth) return
      busy = true
      const [x, y] = viewOf(map)
      // around the middle of the map first, and the rest for when it is zoomed out
      await put('local', kept('local', localArea(x, y), x, y))
      await put('region', kept('region', regionArea(x, y), x, y))
      await put('world', worldArea())
      busy = false
    }
    const moved = () => { timer ??= setTimeout(() => { timer = undefined; void refresh() }, 900) }
    map.on('moveend', moved)
    const poll = setInterval(() => void refresh(), RADAR_FRESH / 5), off = mapSight(map).onChange(() => void refresh())
    void refresh()
    return () => {
      over = true
      clearTimeout(timer)
      clearInterval(poll)
      off()
      map.off('moveend', moved)
      weatherRain.delete(map)
      setRadar(undefined)
      made.dispose()
    }
  }, [map, on])
  return radar
}
