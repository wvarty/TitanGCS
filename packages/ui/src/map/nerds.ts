/**
 * What Stats for nerds shows of a map (fly/map/Nerds.tsx): measured while it is on, and nothing of it is there while it is not.
 * The map is drawn without a rest meanwhile, or there would be no frames to count.
 */
import type { Map as GlMap } from 'maplibre-gl'
import type { ServicesConfig } from '@tgcs/core/api/services-config.ts'
import { ELEVATION_SOURCE, elevationSource } from '@tgcs/core/api/services-config.ts'
import { zoneFor } from '@tgcs/core/map3d/frame.ts'
import { useVehicles } from '../stores/vehicles.ts'
import { readSetting, services } from '../stores/index.ts'
import { deepest } from './camera.ts'
import { EDGE_FROM, EDGE_TO } from './fog.ts'
import { FrameStats } from './frame-stats.ts'
import { drawingOf, groundTilesOf, tileManagersOf, type DrawnTile } from './internals.ts'
import { posesOf } from './poses.ts'
import { frameLoop, mapSight } from './sight.ts'
import { airOf } from './sky.ts'
import { DEM, waitingHeights } from './terrain.ts'
import { isFarOut, isGlobe } from './globe.ts'
import { mapMode, type MapMode } from './view-mode.ts'

/** a bar for each frame, two pixels wide, in 320 */
export const BARS = 160
/** the zooms a ground tile can have */
export const ZOOMS = 23
/** a picture of 256 pixels a side with its smaller copies, in bytes */
const PICTURE = 256 * 256 * 4 * 1.33

export interface Nerds {
  fps: number; average: number; low: number
  /** ms of the latest frame: all of it, the ground's part, and handing pictures to the graphics card */
  cpu: number; ground: number; upload: number
  drawn: number; onGpu: number; known: number
  zooms: readonly number[]
  bytes: number; budget: number
  queued: number; inFlight: number; atOnce: number
  loaded: number; perSecond: number
  /** ms a tile, smoothed: a picture's way here, and the heights' */
  fetch: number; mesh: number
  failed: number; noData: number; offline: number; error: string
  waiting: number; source: string
  mode: MapMode | 'globe'; connected: boolean
  heading: number; pitch: number; fov: number
  range: number; hazeFrom: number; hazeTo: number; maxZoom: number
  zone: number; moves: number
  gpu: string; gl: string; heap: number; heapMost: number
}
type Bad = 'failed' | 'noData' | 'offline'
const smooth = (was: number, ms: number): number => (was ? was * 0.9 + ms * 0.1 : ms)
const isPicture = (id: string): boolean => id.startsWith('base:')

/** A flat map's tiles that are in view and there. */
const shownTiles = (map: GlMap): DrawnTile[] =>
  Object.entries(tileManagersOf(map) ?? {}).flatMap(([id, manager]) => (isPicture(id) && !id.startsWith('base:coarse:') ? manager._inViewTiles?.getAllTiles?.() ?? [] : [])).filter((t) => t.texture)

export class NerdMeter {
  readonly frames = new FrameStats(BARS)
  readonly #map: GlMap
  #cpu = 0
  #ground = 0
  #upload = 0
  #loaded = 0
  #times: number[] = []
  #fetch = 0
  #mesh = 0
  #error = ''
  readonly #started = new WeakMap<object, number>()
  readonly #wrong = new WeakMap<object, Bad>()
  #queue = { queued: 0, inFlight: 0, atOnce: 0 }
  #names: { gpu: string; gl: string } | undefined

  constructor(map: GlMap) {
    this.#map = map
  }
  /** Measures until what it returns is called. */
  start(): () => void {
    const map = this.#map, drawing = drawingOf(map), gl = map.getCanvas().getContext('webgl2')
    let on = true, last = 0, ground = 0, upload = 0
    // what takes how long: MapLibre's own functions, each called as it was with the time beside it
    const undo: (() => void)[] = [], wrapped = new WeakSet<object>()
    const timed = (of: object | undefined | null, name: string, add: (ms: number) => void) => {
      const own = (of as Record<string, unknown> | undefined | null)?.[name]
      if (!of || typeof own !== 'function') return
      const had = Object.hasOwn(of, name), mine = function (this: unknown, ...a: unknown[]): unknown {
        if (!on) return own.apply(this, a)
        const t = performance.now()
        try { return own.apply(this, a) } finally { add(performance.now() - t) }
      }
      Object.assign(of, { [name]: mine })
      undo.push(() => {
        const now = of as Record<string, unknown>
        // something else has put its own over it: that one goes on through this, which measures nothing any more
        if (now[name] !== mine) return
        if (had) now[name] = own
        else delete now[name]
      })
    }
    for (const name of ['texImage2D', 'texSubImage2D', 'generateMipmap']) timed(gl, name, (ms) => { upload += ms })
    const own = drawing?._render, drawn = (at: number, cpu: number) => {
      if (last) this.frames.add(at - last, cpu)
      last = at
      this.#cpu = cpu
      this.#ground = ground
      this.#upload = upload
    }
    const frame = function (this: unknown, stamp: number): unknown {
      const t = performance.now(), made = drawing?.painter?.renderToTexture, tiles = groundTilesOf(map)
      // both are new ones after each change of the ground's source
      if (made && !wrapped.has(made)) { wrapped.add(made); for (const name of ['prepareForRender', 'renderLayer']) timed(made, name, (ms) => { ground += ms }) }
      if (tiles && !wrapped.has(tiles)) { wrapped.add(tiles); timed(tiles, 'update', (ms) => { ground += ms }) }
      ground = upload = 0
      try { return own!.call(this, stamp) } finally {
        drawn(t, performance.now() - t)
      }
    }
    if (drawing && own) {
      drawing._render = frame
      undo.push(() => { if (drawing._render === frame) delete drawing._render })
    }
    type Loading = { sourceId?: string; tile?: DrawnTile }
    const asked = (e: Loading) => { if (e.tile && (isPicture(e.sourceId ?? '') || e.sourceId === DEM)) this.#started.set(e.tile, performance.now()) }
    const came = (e: Loading) => {
      const from = e.tile && this.#started.get(e.tile)
      if (!e.tile || from === undefined || e.tile.state !== 'loaded') return
      this.#started.delete(e.tile)
      this.#wrong.delete(e.tile)
      const now = performance.now()
      this.#loaded++
      this.#times.push(now)
      if (e.sourceId === DEM) this.#mesh = smooth(this.#mesh, now - from)
      else this.#fetch = smooth(this.#fetch, now - from)
    }
    const wrong = (e: { error?: Error & { status?: number }; tile?: DrawnTile }) => {
      if (!e.tile) return
      const none = e.error?.status === 404
      this.#wrong.set(e.tile, none ? (offline() ? 'offline' : 'noData') : 'failed')
      if (!none) this.#error = e.error?.message ?? ''
    }
    const events = [['sourcedataloading', asked], ['sourcedata', came], ['error', wrong]] as unknown as [string, () => void][]
    for (const [name, f] of events) map.on(name as 'move', f)
    const loop = frameLoop(mapSight(map), () => { map.triggerRepaint() })
    return () => {
      on = false
      loop.stop()
      for (const [name, f] of events) map.off(name as 'move', f)
      for (const u of undo.reverse()) u()
    }
  }
  /** Asks the services how many of the map's downloads run and wait. */
  async look(): Promise<void> {
    try { this.#queue = await services.call('tiles.status', {}) } catch { /* they are not there, or old */ }
  }
  read(): Nerds {
    const map = this.#map, now = performance.now(), { frames } = this, drawing = drawingOf(map)
    // a flat map has no ground of its own: what is drawn is the pictures themselves, the finest there are
    const ground = groundTilesOf(map)?.getRenderableTiles?.().filter(Boolean) ?? shownTiles(map), zooms = new Array<number>(ZOOMS).fill(0)
    const side = drawing?.painter?.renderToTexture?.rttSize ?? 0
    let pictures = 0, known = 0, bytes = 0, budget = 0
    const bad = { failed: 0, noData: 0, offline: 0 }
    for (const t of ground) {
      const z = Math.min(ZOOMS - 1, t.tileID.canonical.z)
      zooms[z] = zooms[z]! + 1
      const made = (t.rttObjects?.filter(Boolean).length ?? 0) * side * side * 4
      bytes += made
      budget += made
    }
    for (const [id, manager] of Object.entries(tileManagersOf(map) ?? {})) {
      if (!isPicture(id) && id !== DEM) continue
      const here = manager._inViewTiles?.getAllTiles?.() ?? [], kept = Object.values(manager._outOfViewCache?.data ?? {}).flatMap((of) => of.map((x) => x.value))
      for (const t of [...here, ...kept]) {
        known++
        const size = (t.texture ?? t.demTexture)?.size
        if (!size) continue
        pictures++
        bytes += size[0] * size[1] * 4 * (t.texture ? 1.33 : 1)
      }
      for (const t of here) { const why = t.state === 'errored' ? this.#wrong.get(t) : undefined; if (why) bad[why]++ }
      if (isPicture(id)) budget += (here.length + (manager._outOfViewCache?.max ?? 0)) * PICTURE
    }
    while (this.#times.length && this.#times[0]! < now - 1000) this.#times.shift()
    const air = airOf(map), range = Number.isFinite(air.far) ? air.far * air.metersPerUnit : 0, center = map.getCenter()
    const heap = (performance as { memory?: { usedJSHeapSize: number; jsHeapSizeLimit: number } }).memory
    return {
      fps: frames.current(), average: frames.average(), low: frames.low(), cpu: this.#cpu, ground: this.#ground, upload: this.#upload,
      drawn: ground.length, onGpu: pictures, known, zooms, bytes, budget, ...this.#queue,
      loaded: this.#loaded, perSecond: this.#times.length, fetch: this.#fetch, mesh: this.#mesh, ...bad, error: this.#error,
      waiting: waitingHeights(), source: elevationSource(readSetting(ELEVATION_SOURCE, '')),
      mode: mapMode(map) === '2d' && isGlobe() && isFarOut(map.getZoom() + 1) ? 'globe' : mapMode(map), connected: Object.keys(useVehicles.getState().vehicles).length > 0,
      heading: (map.getBearing() + 360) % 360, pitch: map.getPitch() - 90, fov: map.getVerticalFieldOfView(),
      range, hazeFrom: range * EDGE_FROM, hazeTo: range * EDGE_TO, maxZoom: Math.round(deepest(map)) + 1,
      zone: zoneFor(center.lat, center.lng), moves: posesOf(map).moves, ...this.#card(), heap: heap?.usedJSHeapSize ?? 0, heapMost: heap?.jsHeapSizeLimit ?? 0,
    }
  }
  /** The graphics card and its driver, as WebGL has them. */
  #card(): { gpu: string; gl: string } {
    if (this.#names) return this.#names
    const gl = this.#map.getCanvas().getContext('webgl2'), info = gl?.getExtension('WEBGL_debug_renderer_info')
    const of = (what: number | undefined) => (gl && what !== undefined ? String(gl.getParameter(what) ?? '') : '')
    return (this.#names = { gpu: of(info?.UNMASKED_RENDERER_WEBGL) || of(gl?.RENDERER), gl: of(gl?.VERSION) })
  }
}
const offline = (): boolean => readSetting('offline', false) || readSetting('mapCache', '' as NonNullable<ServicesConfig['mapCache']> | '') === 'CacheOnly'
