import { Weather } from './WeatherOverlay.tsx'
import 'maplibre-gl/dist/maplibre-gl.css'
import './MapView.css'
import './worker.ts'
import { create } from 'zustand'
import { createContext, use, useEffect, useLayoutEffect, useRef, useState, type MouseEvent as ReactMouseEvent, type ReactNode } from 'react'
import { AJAXError, config, Map as GlMap, type MapMouseEvent, type StyleSpecification } from 'maplibre-gl'
import type { MapProvider } from '@tgcs/core/api/services.ts'
import { metersPerPixel } from '@tgcs/core/util/mercator.ts'
import { sleep } from '@tgcs/core/util/time.ts'
import { IconButton, Pill } from '../components/index.ts'
import { tileUrl } from '../stores/browser.ts'
import { isFinger, pixelRatio, useForm } from '../stores/form.ts'
import { GLOBE_LEAST, useGlobe } from './globe.ts'
import { useLimited } from './quality.ts'
import { readSetting, services, useUnits, useVehicles, writeSetting } from '../stores/index.ts'
import { useSteady } from '../stores/steady.ts'
import { useShown } from '../shell/shortcuts.ts'
import { goesOn, useSight } from '../shell/shown.ts'
import { placeOnReturn } from './place.ts'
import { offerMap } from './capture.ts'
import { drawInSight, mapSight, setMapSight } from './sight.ts'
import { blenderControls, deepest, dress, isDriven, level, placeOf, setDeepest, viewZoom, zoomBy } from './camera.ts'
import { addClouds } from './clouds.ts'
import { scaleBar } from './scale.ts'
import { addPoles, paintPoles } from './poles.ts'
import { addStars } from './stars.ts'
import { sky } from './sky.ts'
import { forget } from './terrain.ts'
import { PointerMark } from './PointerMark.tsx'
import { rightAsMiddle } from './right-button.ts'
import { firstPlace } from '../sitl/locations.ts'
import { amount, token, useTokens } from '../theme/tokens.ts'

const Context = createContext<GlMap | undefined>(undefined)
/** The MapLibre map around this component. */
export const useMap = (): GlMap => {
  const map = use(Context)
  if (!map) throw new Error('useMap outside a MapView')
  return map
}

let providers: Promise<MapProvider[]> | undefined
const useProviderList = create<{ list: MapProvider[] }>(() => ({ list: [] }))
/** Every map provider. Asked for once; after a failure, asked again. */
export function useProviders(): MapProvider[] {
  useEffect(() => { loadProviders().catch((e: unknown) => console.error('No map providers', e)) }, [])
  return useProviderList((s) => s.list)
}
function loadProviders(): Promise<MapProvider[]> {
  return (providers ??= services.call('tiles.providers', {}).then((list) => {
    useProviderList.setState({ list })
    return list
  }, (e: unknown) => {
    providers = undefined
    throw e
  }))
}
/** Asks again after a map's address or key was set. The services learn of a setting a moment after it is saved, so it waits for `until`. */
export async function refreshProviders(until: (list: MapProvider[]) => boolean = () => true): Promise<void> {
  for (let i = 0; i < 20; i++) {
    providers = undefined
    if (until(await loadProviders())) return
    await sleep(100)
  }
}
export const pickProvider = (list: MapProvider[], id: string): MapProvider | undefined =>
  list.find((p) => p.id === id) ?? list.find((p) => p.default) ?? list[0]

const TILE = 256
/** the zoom a map opens at, as everyone else counts it */
const OPENS = 16
/** the deepest zoom of the coarse pictures that are drawn under the map's own, and how many tiles a map that can be tilted keeps */
const COARSE = 10, KEPT = 700
// MapLibre asks for 16 tiles at a time, and for 8 while the map moves, which one that follows a vehicle always does, one after the
// other: a tilted view has two hundred of heights and as many pictures, and with 64 at a time no picture was asked for before the
// last of the heights was there. They come from this computer's cache, or through it, and how many are fetched at once is the
// services' to say (tiles/tiles.ts).
config.MAX_PARALLEL_IMAGE_REQUESTS = 1000
config.MAX_PARALLEL_IMAGE_REQUESTS_PER_FRAME = 1000
/** The theme's tone for the imagery. On the tiles' own layers, so that what is drawn over them keeps its colors. */
const tone = () => ({ 'raster-saturation': amount('map.imagery.saturation'), 'raster-contrast': amount('map.imagery.contrast'), 'raster-brightness-max': amount('map.imagery.brightness') })
/** what the services say of a map that turned this app away */
const BLOCKED = 'blocks this app'
/** The style for one provider: its layers, bottom first. MapLibre's zoom is one less than everyone else's for 256-pixel tiles. */
export function providerStyle(p: MapProvider | undefined): StyleSpecification {
  const ids = p ? (p.layers?.length ? p.layers : [p.id]) : []
  const source = (id: string, maxzoom: number) => ({
    type: 'raster' as const, tiles: [tileUrl(id, '{z}', '{x}', '{y}')], tileSize: TILE, minzoom: p?.minZoom ?? 0, maxzoom,
    ...(p?.bounds && { bounds: [p.bounds.west, p.bounds.south, p.bounds.east, p.bounds.north] as [number, number, number, number] }),
  })
  // Under the map's own pictures, the same from far fewer and coarser tiles, which are there at once and stay: the ground is
  // never bare while the fine ones of a place newly in view are on their way
  const coarse = ids[0] !== undefined && (p?.maxZoom ?? 19) > COARSE && (p?.minZoom ?? 0) < COARSE ? ids[0] : undefined
  return {
    version: 8,
    sources: { ...(coarse !== undefined && { [`base:coarse:${coarse}`]: source(coarse, COARSE) }), ...Object.fromEntries(ids.map((id) => [`base:${id}`, source(id, p?.maxZoom ?? 19)])) },
    layers: [
      { id: 'ground', type: 'background', paint: { 'background-color': token('map.ground') } },
      ...(coarse !== undefined ? [{ id: `base:coarse:${coarse}`, type: 'raster' as const, source: `base:coarse:${coarse}`, paint: { 'raster-fade-duration': 0, ...tone() } }] : []),
      ...ids.map((id) => ({ id: `base:${id}`, type: 'raster' as const, source: `base:${id}`, paint: { 'raster-fade-duration': 100, ...tone() } })),
    ],
  }
}

export interface LngLat { lng: number; lat: number }
export interface MapViewProps {
  /** the setting the chosen provider is kept under: TP's MapType, shared by FLY and PLAN */
  provider?: string
  /** settings that keep the position, as TP's maplast_lat, _lng and _zoom */
  remember?: string
  /** where it opens, its zoom as everyone else counts it. It keeps no place then */
  opens?: { lat: number; lng: number; zoom: number }
  onClick?: (at: LngLat, e: MapMouseEvent) => void
  onDoubleClick?: (at: LngLat, e: MapMouseEvent) => void
  onContextMenu?: (at: LngLat, e: ReactMouseEvent) => void
  onPointer?: (at: LngLat | undefined) => void
  /** it can be tilted and turned into the 3D map (camera.ts) */
  tilt?: boolean
  /** no clouds are over it, not the weather's either, whatever Map Settings has */
  cloudless?: boolean
  /** false: no wind, rain nor clouds on it, whatever is chosen in Map Settings */
  weather?: boolean
  /** layers and controls: they find the map with useMap */
  children?: ReactNode
  label?: string
  /** the FLY or PLAN screen's map: a plugin with map.read may see it while it is shown (capture.ts) */
  screen?: 'fly' | 'plan'
}

/** Writes down where a map is, for the next one to go on from: where a vehicle's camera is, that is from above. */
function keepPlace(map: GlMap, remember: string | undefined): void {
  if (remember === undefined) return
  const driven = isDriven(map), { lat, lng } = placeOf(map)
  writeSetting(`${remember}_lat`, Number(lat.toFixed(7)))
  writeSetting(`${remember}_lng`, Number(lng.toFixed(7)))
  writeSetting(`${remember}_zoom`, driven ? OPENS : Number((map.getZoom() + 1).toFixed(2)))
}

/** a press that goes farther than this, in px, moves the map and is no click: as MapLibre has it (clickTolerance) */
const STILL = 3
/**
 * A click on the map is a press that stays where it is, and a double click is two of them. The system says one after a drag too, and
 * a double one after two that begin at the same place. MapLibre leaves out the first alone. A finger never stays quite where it is,
 * and the system says no click after a drag of it.
 */
function stillClicks(el: HTMLElement): () => void {
  let from: { x: number; y: number } | undefined, moved = false, before = false
  const down = (e: PointerEvent) => {
    before = moved
    moved = false
    from = { x: e.clientX, y: e.clientY }
  }
  const move = (e: PointerEvent) => { if (from && e.pointerType !== 'touch' && Math.hypot(e.clientX - from.x, e.clientY - from.y) >= STILL) moved = true }
  const up = () => { from = undefined }
  // what is drawn over the map, a marker, has its own ways
  const click = (e: MouseEvent) => { if ((moved || (e.type === 'dblclick' && before)) && (e.target === el || e.target instanceof HTMLCanvasElement)) e.stopPropagation() }
  // before MapLibre and the map's own listeners, which are on the same element
  const capture = { capture: true }
  el.addEventListener('pointerdown', down, capture)
  el.addEventListener('pointermove', move, capture)
  el.addEventListener('pointerup', up, capture)
  el.addEventListener('pointercancel', up, capture)
  el.addEventListener('click', click, capture)
  el.addEventListener('dblclick', click, capture)
  return () => {
    el.removeEventListener('pointerdown', down, capture)
    el.removeEventListener('pointermove', move, capture)
    el.removeEventListener('pointerup', up, capture)
    el.removeEventListener('pointercancel', up, capture)
    el.removeEventListener('click', click, capture)
    el.removeEventListener('dblclick', click, capture)
  }
}
/** A map of the chosen provider, seen from above until it is tilted. Layers go inside it. */
export function MapView({ provider = '', opens, remember: kept = 'maplast', tilt = false, cloudless = false, weather = true, onClick, onDoubleClick, onContextMenu, onPointer, children, label = 'Map', screen }: MapViewProps) {
  const box = useRef<HTMLDivElement>(null)
  const [start] = useState(opens), remember = start ? undefined : kept
  const [map, setMap] = useState<GlMap>()
  const [blocked, setBlocked] = useState(false)
  // WebGL, which the map is drawn with, refused: the screen around it goes on without it
  const [failed, setFailed] = useState(false)
  const calls = useRef({ onClick, onDoubleClick, onPointer })
  // with Limited none can be tilted: it is a flat map, as those that never could (quality.ts)
  const limited = useLimited(), tilts = tilt && !limited
  const list = useProviders()
  const chosen = pickProvider(list, provider)
  useEffect(() => { calls.current = { onClick, onDoubleClick, onPointer } })
  /** whether its screen is the one open, now and at the last look */
  const shown = useShown(), was = useRef(shown)
  /** whether its screen is on the screen, for what draws the map each frame (sight.ts): the same for as long as the map is */
  const sight = useSight()

  useEffect(() => {
    let m: GlMap
    const at = start ?? { lng: readSetting(`${remember}_lng`, firstPlace.Lng), lat: readSetting(`${remember}_lat`, firstPlace.Lat), zoom: readSetting(`${remember}_zoom`, OPENS) }
    try {
      m = new GlMap({
        container: box.current!, style: providerStyle(undefined), attributionControl: false, doubleClickZoom: false, dragRotate: false, pitchWithRotate: false,
        center: [at.lng, at.lat], zoom: Math.max(0, at.zoom - 1),
        maxZoom: 23, fadeDuration: 0, trackResize: false, maxPitch: tilts ? 85 : 0,
        // What was in view a moment ago is still there when the map comes back to it. MapLibre keeps no more than so many screens'
        // tiles, five by itself, whatever number it is given: 100 in a small window. Not on a phone or a tablet, which have no memory for it
        ...(tilts && { maxTileCacheSize: KEPT, ...(!isFinger() && { maxTileCacheZoomLevels: 50 }) }),
      })
    } catch (e) {
      console.warn('No map:', e)
      setFailed(true)
      return
    }
    setFailed(false)
    // before anything is put on it, which rests while it is out of sight
    setMapSight(m, sight)
    const rest = drawInSight(m)
    m.touchZoomRotate.disableRotation()
    // two fingers dragged up would tilt it without its terrain: the 3D button and the mouse do (camera.ts)
    m.touchPitch.disable()
    m.keyboard.disableRotation()
    m.on('click', (e) => calls.current.onClick?.(e.lngLat, e))
    const steady = stillClicks(m.getCanvasContainer())
    m.on('dblclick', (e) => calls.current.onDoubleClick?.(e.lngLat, e))
    m.on('mousemove', (e) => calls.current.onPointer?.(e.lngLat))
    m.on('mouseout', () => calls.current.onPointer?.(undefined))
    // a tile that is missing is drawn over by its parent; anything else is worth a line
    m.on('error', (e) => {
      // the services say why: a map that turned this app away stays empty otherwise
      const body = e.error instanceof AJAXError && e.error.status === 502 ? e.error.body : undefined
      body?.text().then((t) => { if (t.includes(BLOCKED)) setBlocked(true) }, () => undefined)
      if (!/AJAXError|Failed to fetch|404/.test(e.error.message)) console.error(e.error)
    })
    let timer: ReturnType<typeof setTimeout> | undefined
    const save = () => { keepPlace(m, remember) }
    // not while a vehicle is being followed: that moves the map many times a second. Nor while another screen is open: the place
    // is that screen's map's then, though this one may go on after its vehicle
    m.on('moveend', () => {
      clearTimeout(timer)
      timer = setTimeout(() => {
        timer = undefined
        if (was.current) save()
      }, 1500)
    })
    const controls = tilts ? [blenderControls(m), rightAsMiddle(m.getCanvasContainer())] : []
    m.once('style.load', () => {
      if (tilts) { dress(m, !cloudless); addStars(m); addPoles(m) }
      // Limited's rain lies under the map's lines too
      else if (tilt) addClouds(m, false)
      setMap(m)
    })
    // The programs of what is drawn only on a map tilted to its horizon, the sky's first: made ready once the map is there, by one
    // picture from low over it that nobody sees, and not as the camera first flies down into a vehicle, which waited for them
    if (tilts) m.once('idle', () => {
      try {
        const was = { center: m.getCenter(), zoom: m.getZoom(), pitch: m.getPitch(), bearing: m.getBearing() }
        m.jumpTo({ pitch: m.getMaxPitch() })
        m.redraw()
        m.jumpTo(was)
        m.redraw()
      } catch { /* the map was taken away */ }
    })
    // in the same frame as its box: its own way is every 50 ms, which lags behind a bar that is dragged and a panel that comes in.
    // Out of sight it is drawn as it is back; not only then where it rests on the screen, which another size leaves empty
    const sizes = new ResizeObserver(() => {
      if (!box.current?.clientWidth) return
      m.resize()
      if (sight.shown() || mapSight(m).shown()) m.redraw()
    })
    sizes.observe(box.current!)
    const unoffer = screen ? offerMap(m, screen, () => was.current) : undefined
    return () => {
      unoffer?.()
      sizes.disconnect()
      rest()
      // the next map, of this screen or another, goes on from here
      if (timer !== undefined && was.current) save()
      clearTimeout(timer)
      setMap(undefined)
      for (const off of controls) off()
      steady()
      forget(m)
      m.remove()
    }
  }, [start, remember, tilts, limited, cloudless, sight, screen])

  // A map that stays while another screen is open (Shell.tsx): as its screen is left it says where it is, before the map of
  // the one that is opened asks, and as it is back it goes there, but for FLY's with a vehicle (place.ts)
  useLayoutEffect(() => {
    if (map && !shown && was.current) keepPlace(map, remember)
  }, [map, shown, remember])
  useEffect(() => {
    const back = shown && !was.current
    was.current = shown
    if (!map || !back || remember === undefined) return
    const { lng, lat } = map.getCenter()
    const left = { lat: readSetting(`${remember}_lat`, lat), lng: readSetting(`${remember}_lng`, lng), zoom: Math.max(0, readSetting(`${remember}_zoom`, map.getZoom() + 1) - 1) }
    const to = placeOnReturn({ lat, lng, zoom: map.getZoom() }, left, sight.screen === 'fly' && Object.keys(useVehicles.getState().vehicles).length > 0)
    if (to) map.jumpTo({ center: [to.lng, to.lat], zoom: to.zoom })
  }, [map, shown, remember])

  // as fine as the screen and no finer, where the page is scaled
  const scale = useForm((s) => s.scale)
  useEffect(() => { if (map && map.getPixelRatio() !== pixelRatio()) map.setPixelRatio(pixelRatio()) }, [map, scale])
  useEffect(() => {
    if (!map || !chosen) return
    setBlocked(false)
    // only the base is exchanged: what others have added stays, with its order
    map.setStyle(providerStyle(chosen), {
      transformStyle: (before, next) => ({
        ...next,
        // the ground's heights, the sky and the shape of a tilted map stay
        ...(before?.projection && { projection: before.projection }), ...(before?.terrain && { terrain: before.terrain }), ...(before?.sky && { sky: before.sky }),
        sources: { ...Object.fromEntries(Object.entries(before?.sources ?? {}).filter(([k]) => !k.startsWith('base:'))), ...next.sources },
        layers: [...next.layers, ...(before?.layers ?? []).filter((l) => l.id !== 'ground' && !l.id.startsWith('base:'))],
      }),
    })
    setDeepest(map, Math.min(23, chosen.maxZoom + 3))
    paintPoles(map, chosen)
  }, [map, chosen])
  const globe = useGlobe() && tilts
  useEffect(() => {
    if (!map) return
    map.setProjection({ type: globe ? 'globe' : 'mercator' })
    map.setMinZoom(globe ? GLOBE_LEAST - 1 : 0)
    level(map)
  }, [map, globe])

  useEffect(() => (map ? useTokens.subscribe(() => {
    if (map.getLayer('ground')) map.setPaintProperty('ground', 'background-color', token('map.ground'))
    if (map.getTerrain()) map.setSky(sky())
    for (const { id } of map.getStyle().layers) if (id.startsWith('base:')) for (const [k, v] of Object.entries(tone())) map.setPaintProperty(id, k as keyof ReturnType<typeof tone>, v)
  }) : undefined), [map])

  return (
    <div className="map" role="application" aria-label={label} onContextMenu={(e) => {
      if (!map || !onContextMenu || !(e.target instanceof HTMLCanvasElement || (e.target as Element).closest('.maplibregl-marker'))) return
      e.preventDefault()
      const r = box.current!.getBoundingClientRect()
      onContextMenu(map.unproject([e.clientX - r.left, e.clientY - r.top]), e)
    }}>
      <div className="gl" ref={box} />
      {map && <Context value={map}>{/* made again it would all come in anew */ tilt && (shown || goesOn(sight.screen)) && weather && <Weather cloudless={cloudless} />}{children}{tilt && <PointerMark />}</Context>}
      {blocked && <span className="pill ghost s12 blocked" role="status">{chosen?.name} blocks this app. Choose another map in Map Type.</span>}
      {failed && <span className="pill ghost s12 blocked" role="status">No map: WebGL could not be started on this computer.</span>}
      <span className="credit">{[chosen?.attribution, tilts && 'Mapzen'].filter(Boolean).join(', ')}</span>
    </div>
  )
}

/** The zoom of the view that is shown (camera.ts viewZoom), as everyone else counts it. */
export function useZoom(): number {
  const map = useMap()
  const [zoom, setZoom] = useSteady(() => viewZoom(map) + 1)
  useEffect(() => {
    const on = () => { setZoom(viewZoom(map) + 1) }
    map.on('zoom', on)
    // MapLibre has a zoom of its own doing without saying so: one that keeps the camera out of the ground
    map.on('moveend', on)
    return () => {
      map.off('zoom', on)
      map.off('moveend', on)
    }
  }, [map, setZoom])
  return zoom
}

/**
 * The zoom's bar. Its ends are those of the map's own views, whatever MapLibre's limit is at the moment, and its knob is at the
 * zoom of the view that is shown: so it is where the view is all the way through a flight, and stays there when that lands.
 */
export function ZoomRail() {
  const map = useMap()
  // a map that can't be tilted is flat
  const min = useGlobe() && map.getMaxPitch() > 0 ? GLOBE_LEAST : 1, max = deepest(map) + 1
  // a camera that goes with a vehicle is nearer than the deepest
  const zoom = Math.min(max, Math.max(min, useZoom()))
  const to = (e: React.PointerEvent<HTMLDivElement>) => {
    const r = e.currentTarget.getBoundingClientRect()
    map.jumpTo({ zoom: max - 1 - Math.min(1, Math.max(0, (e.clientY - r.top) / r.height)) * (max - min) })
  }
  return (
    <Pill className="zoom" data-part="map-zoom">
      <IconButton icon="plus" label="Zoom in" iconSize={17} onClick={() => zoomBy(map, 1)} />
      <span className="n s12">{Math.round(zoom)}</span>
      <div className="rail" role="slider" aria-label="Zoom" aria-valuemin={min} aria-valuemax={max} aria-valuenow={Math.round(zoom)} tabIndex={0}
        onKeyDown={(e) => {
          if (e.key === 'ArrowUp') zoomBy(map, 1)
          if (e.key === 'ArrowDown') zoomBy(map, -1)
        }}
        onPointerDown={(e) => {
          e.currentTarget.setPointerCapture(e.pointerId)
          to(e)
        }}
        onPointerMove={(e) => { if (e.currentTarget.hasPointerCapture(e.pointerId)) to(e) }}>
        <i data-part="map-zoom-knob" style={{ top: `${((max - zoom) / (max - min)) * 100}%` }} />
      </div>
      <IconButton icon="minus" label="Zoom out" iconSize={17} onClick={() => zoomBy(map, -1)} />
    </Pill>
  )
}

/** The map's scale bar, in feet and miles where distances are in feet. */
export function Scale() {
  const map = useMap()
  const zoom = useZoom() - 1
  const feet = useUnits().dist.name === 'ft'
  const { width, text } = scaleBar(metersPerPixel(map.getCenter().lat, zoom), feet)
  return <div className="scale"><i style={{ width }} /><span className="n">{text}</span></div>
}
