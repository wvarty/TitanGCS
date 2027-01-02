/**
 * The map's camera in whichever view it is (view-mode.ts): its angle of view and depth, what is kept of it while something else
 * drives it, its glides and controls, and the map dressed for it. The mouse and the trackpad turn it as Blender's do, and as in
 * Blender the view from above is all but without perspective, so that what is high up is over its place on the ground there.
 */
import { LngLat, MercatorCoordinate, type Map as GlMap } from 'maplibre-gl'
import { DEG, easeInOutCubic } from '@tgcs/core/util/math.ts'
import { metersPerPixel, metersPerWorld } from '@tgcs/core/util/mercator.ts'
import { readSetting } from '../stores/index.ts'
import { isFinger } from '../stores/form.ts'
import { onSettings } from '../stores/settings.ts'
import { keepAround, type Eye } from './around.ts'
import { addClouds } from './clouds.ts'
import { setTerrain } from './terrain.ts'
import { cameraEye } from './eye.ts'
import { hookFog } from './fog.ts'
import { haze } from './fog-setting.ts'
import { glCameraOf, groundTilesOf, tiledSourceOf, tileManagersOf, type GroundTiles, type Projected } from './internals.ts'
import { airOf, sky } from './sky.ts'
import { cancelFrame, nextFrame } from './pace.ts'
import { FLAT_UNDER, isFarOut } from './globe.ts'
import { cameraOf, free, mapMode, note, setMapMode } from './view-mode.ts'
import { eyeDistance, eyeOf } from './views.ts'

/** where the 3D button tilts the map to, and how far a person can, in degrees from straight down */
export const TILT = 50
const MAX_PITCH = 80
/** the camera's angle of view from above, MapLibre's own at a tilt, and the tilt by which it has gone from the one to the other */
const FLAT_FOV = 2, FOV = 36.87, FULL = 25
/** how far a tilted map is drawn, in meters: as far in the 3D view as from a vehicle, so that as much is seen in both */
export const FAR = 300_000
/** Seen from above only (globe.ts isFarOut): tilted, a whole flat world is a slab with the sky round it, and its edges walls. */
const farOut = (map: GlMap): boolean => isFarOut(map.getZoom() + 1)
/** degrees for a pixel dragged with the middle button, and for one of two fingers */
const TURN = 0.3, FINGERS = 0.25
/** the setting that has two fingers on a trackpad turn the map: on until turned off, and off with Limited */
export const TRACKPAD = 'Map_TrackpadControls'

/**
 * From how near to how far the map draws, in MapLibre's own measure, a pixel at the middle of the view; none is MapLibre's own.
 * Its own starts at a fiftieth of the screen's height before the eye: hundreds of meters when the middle of the view is far
 * ahead, as it is for a camera that looks level, where the vehicle in front of it and the ground under it would not be drawn;
 * and too coarse a depth from as far above as the view without perspective is. MapLibre has no call for it, so its camera's
 * state is changed as its own code does (maplibre-gl 6.22 Camera.applyStateChange, nearFarZOverride); without that the map is
 * as it was.
 */
function depthPixels(map: GlMap, range: { near: number; far: number } | undefined): void {
  const camera = glCameraOf(map)
  if (typeof camera?.applyStateChange !== 'function') return
  try {
    camera.applyStateChange((view) => (range || view.nearFarZOverride ? { ...view, nearFarZOverride: range ? { nearZ: range.near, farZ: range.far } : null } : view))
  } catch { /* another MapLibre */ }
}
/** The same in meters, for a camera that goes with a vehicle. `at`: the view it is for, where that is not the map's yet. */
export function depthRange(map: GlMap, range: { near: number; far: number } | undefined, at = { lat: map.getCenter().lat, zoom: map.getZoom() }): void {
  const each = 1 / metersPerPixel(at.lat, at.zoom)
  depthPixels(map, range && { near: range.near * each, far: range.far * each })
}

/**
 * How high over the ground the view is, in meters. From above the camera is all but without perspective, and so many times
 * further off than it looks: there it is as high as one with the usual angle of view would be for the same picture.
 */
export function viewHeight(map: GlMap): number {
  if (!free(map)) return cameraEye(map).alt - map.getCenterElevation()
  return eyeDistance(map.getZoom(), FOV, map.getCenter().lat, map.getContainer().clientHeight || 1) * Math.cos(map.getPitch() * DEG)
}
/** The same above the sea: how high the light and the sky are to be for (daylight.ts), and not the camera's own height, a hundred kilometers from above. */
export const viewAltitude = (map: GlMap): number => viewHeight(map) + map.getCenterElevation()
/** While a camera is driven its angle of view and depth are the driver's, and it may come nearer than the map's own views do. */
export const setDriven = (map: GlMap, on: boolean): void => {
  const c = cameraOf(map)
  if (on) c.deepest ??= map.getMaxZoom()
  else c.overGround = undefined
  c.driven = on
}
export const isDriven = (map: GlMap): boolean => cameraOf(map).driven === true
/** The place a map is at: its middle, or its camera where that goes with a vehicle, in Chase and FPV, and looks far past it. */
export const placeOf = (map: GlMap): { lat: number; lng: number } => (isDriven(map) ? cameraEye(map) : map.getCenter())
/** How high a driven camera is over the ground at `lat`, in meters: what the ground's detail is chosen by (holdDetail). */
export const setOverGround = (map: GlMap, meters: number, lat: number): void => {
  cameraOf(map).overGround = meters / metersPerWorld(lat)
}
const held = new WeakSet<object>()
/**
 * The ground's detail by how far each piece of it is from the camera, as MapLibre has it (covering_tiles.ts
 * createCalculateTileZoomFunction, with its own numbers), but with the camera's height over the ground where it has its height
 * over the middle of its view. That middle is where a driven camera's look meets the ground, and for a look that is level or
 * up, which never does, at the camera's own height: MapLibre took the camera to be on the ground, and left the far ground out,
 * so that hills came and went as the nose went up and down. By the maintainer.
 */
function holdDetail(map: GlMap): void {
  holdGround(map)
  // the sources by MapLibre's own list of them (6.22 Style.tileManagers), and not a copy of the whole style each time
  const sources = tileManagersOf(map) ?? {}
  for (const id of Object.keys(sources)) {
    const source = tiledSourceOf(map, id)
    if (!source || held.has(source)) continue
    held.add(source)
    // MapLibre's own rule, which a source has only once it is asked for it
    map.setSourceTileLodParams(9.314, 3, id)
    const own = source.calculateTileZoom!
    source.calculateTileZoom = (centerZoom, toTile2d, toTileUp, toCenter3d, fov) => {
      const over = cameraOf(map).overGround
      return own(centerZoom, toTile2d, over === undefined ? toTileUp : Math.min(over, toCenter3d * 0.999), toCenter3d, fov)
    }
  }
}
/**
 * The camera the tiles the ground is drawn in are chosen for, in place of a driven one (holdGround): where that is, `over`
 * meters over the ground, but looking straight down at the ground under it, at the zoom that has what is as far as large.
 */
export function groundCamera(camera: Pick<Projected, 'zoom' | 'cameraToCenterDistance' | 'worldSize'>, eye: { lat: number; lng: number; alt: number }, over: number) {
  // in pixels, as MapLibre has its own: a meter at the eye's latitude, times the world's width
  const far = over * MercatorCoordinate.fromLngLat([eye.lng, eye.lat], 0).meterInMercatorCoordinateUnits() * camera.worldSize
  return { center: new LngLat(eye.lng, eye.lat), elevation: eye.alt - over, pitch: 0, pitchInRadians: 0, cameraToCenterDistance: far, zoom: camera.zoom + Math.log2(camera.cameraToCenterDistance / far) }
}
const grounded = new WeakSet<object>()
/**
 * The tiles the ground is drawn in, by the camera's height over the ground too, as every source's are (holdDetail). MapLibre
 * chooses them by its own rule, which nothing sets (6.22 TerrainTileManager.update, without the sources' calculateTileZoom):
 * by the camera's height over the middle of its view. For a driven camera that looks level that middle is at its own height:
 * the further ground was all taken for seen at no angle, and drawn in a few tiles of the whole world, coarser the nearer to
 * level the nose came, and finer again as it went up or down. So MapLibre chooses them for another camera, at the same place
 * and looking straight down (groundCamera), for which its rule comes to the sources' own; what is in view it still finds by the
 * camera as it is, whose picture's edges that one keeps. The heights' own tiles, which it has chosen first, are chosen for
 * the camera as it is. By the maintainer: the ground is the same however the nose is. With another MapLibre it is as it was.
 */
function holdGround(map: GlMap): void {
  const tiles = groundTilesOf(map)
  if (!tiles || grounded.has(tiles) || typeof tiles.update !== 'function' || typeof tiles.tileManager?.update !== 'function') return
  grounded.add(tiles)
  const own = tiles.update
  tiles.update = function (this: GroundTiles, whole: Projected, world: unknown, terrain: unknown): boolean {
    const camera = whole.projection === 'globe' && !whole.globeness && whole.mercator ? whole.mercator : whole
    const over = cameraOf(map).overGround, heights = this.tileManager
    if (over === undefined || camera.projection !== 'mercator' || typeof heights?.update !== 'function') return own.call(this, camera, world, terrain)
    const eye = cameraEye(map), put = groundCamera(camera, eye, over * metersPerWorld(eye.lat))
    if (!Object.values(put).every((v) => typeof v !== 'number' || Number.isFinite(v))) return own.call(this, camera, world, terrain)
    const seen = Object.create(camera, Object.fromEntries(Object.entries(put).map(([k, value]) => [k, { value, enumerable: true }]))) as Projected
    const theirs = heights.update
    heights.update = function (this: unknown, _seen: Projected, w: unknown, t: unknown): unknown { return theirs.call(this, camera, w, t) }
    try { return own.call(this, seen, world, terrain) } finally { heights.update = theirs }
  }
}
/**
 * The deepest zoom of the map's own views: its provider's. A driven camera has MapLibre's limit raised for as long as it is
 * driven (fly/map/Director.tsx), so what shows the zoom, its bar, measures by this one and not by MapLibre's of the moment.
 */
export function setDeepest(map: GlMap, zoom: number): void {
  const c = cameraOf(map)
  c.deepest = zoom
  if (!c.driven) map.setMaxZoom(zoom)
}
export const deepest = (map: GlMap): number => cameraOf(map).deepest ?? map.getMaxZoom()
/**
 * The zoom of the view that is shown. The map's own; while its camera is driven, the zoom of a view from above that has what the
 * camera looks at as large: MapLibre's then is of a place somewhere before the camera, by which it chooses the ground's detail,
 * and is another. A flight ends at the zoom it showed last.
 */
export const viewZoom = (map: GlMap): number => cameraOf(map).shows ?? map.getZoom()
export const setViewZoom = (map: GlMap, zoom: number | undefined): void => { cameraOf(map).shows = zoom }
/**
 * The camera's angle of view for its tilt: all but none from above, MapLibre's own from FULL degrees on, the scale at the
 * middle staying as it is. From above the picture then starts well before the ground and ends well behind it.
 */
export const fovFor = (pitch: number): number => FLAT_FOV + (FOV - FLAT_FOV) * Math.min(1, Math.max(0, pitch) / FULL)
export function fit(map: GlMap): void {
  const high = map.getContainer().clientHeight
  // one that is hidden has no height to see it by, and a camera that can't be: it is done as the map is there again, with its size
  if (!high || !free(map) || cameraOf(map).driven) return
  const pitch = map.getPitch(), fov = fovFor(pitch)
  // Where the picture starts is by how far the camera is, which is by its angle: with another angle the start that was set is
  // somewhere else, under the ground for a camera that has come much nearer, and MapLibre takes a camera whose picture starts
  // in the ground out of it by zooming out, and says nothing (6.22 raiseCameraByPitchAndZoom). So the angle is changed with
  // MapLibre's own start, and the map's is set for it after.
  if (Math.abs(map.getVerticalFieldOfView() - fov) > 0.01) {
    depthPixels(map, undefined)
    map.setVerticalFieldOfView(fov)
  }
  const away = high / 2 / Math.tan((fov * Math.PI) / 360)
  // Tilted it starts where MapLibre's own does. That one ends at some 26 times the camera's height, a few kilometers near the
  // ground, and the air is whole there (fog.ts): the ground went into it, and came out at once as Chase or FPV was flown to
  depthPixels(map, pitch < FULL ? { near: away * NEAR, far: away * farTimes(map, away) } : { near: high / 50, far: Math.max(FAR / metersPerPixel(map.getCenter().lat, map.getZoom()), away * 30) })
}
/**
 * Where the picture from above starts, of the way to the middle of the view. The ground's depth is kept in bytes that can't tell
 * the middle of their range (weather-shaders.ts past): from 0.3 on that was right at the ground, which stood up to 300 m too high
 * there, out of the clouds that were over it.
 */
export const NEAR = 0.1
/**
 * How many times as far as the middle of the view the picture from above goes: four, and as much more, by doubling, as the
 * ground needs. The middle is at the height of a vehicle the map goes with (follow.ts), and zoomed in on one that is 2000 m
 * up, the ground is far behind it: at four times nothing of it was drawn, and the map was gray.
 */
export function timesFor(away: number, middle: number): number {
  // down to the lowest land there is, along the edge of the view at the most tilt it has from above
  const down = Math.max(0, middle + 500) / Math.cos((FULL + FOV / 2) * DEG)
  let times = 4
  while (away * times < away + down) times *= 2
  return times
}
const farTimes = (map: GlMap, away = map.getContainer().clientHeight / 2 / Math.tan((fovFor(map.getPitch()) * Math.PI) / 360)): number =>
  timesFor(away * metersPerPixel(map.getCenter().lat, map.getZoom()), map.getCenterElevation())
/**
 * The camera for the ground that is kept loaded round it (around.ts). From above the map's own is all but without perspective
 * and far up, where everything round it would be as near as what is in view: there it is the camera the tilted view of this
 * zoom has, which a tilt brings, and the ground is kept four times as far round it as that camera is up: several times what
 * the tilt of the 3D view shows, and not the hundred kilometers to a horizon that is not looked at, with their heights to
 * fetch. Not on a phone or a tablet, which have no memory for it.
 */
function eyeFor(map: GlMap): Eye | undefined {
  if (isFinger()) return undefined
  const c = map.getCenter(), high = map.getContainer().clientHeight || 1, fov = Math.max(map.getVerticalFieldOfView(), FOV)
  const eye = eyeOf({ lat: c.lat, lng: c.lng, alt: map.getCenterElevation(), d: eyeDistance(map.getZoom(), fov, c.lat, high), bearing: map.getBearing(), pitch: map.getPitch(), roll: 0, fov })
  const height = Math.max(2, eye.alt - (map.queryTerrainElevation([eye.lng, eye.lat]) ?? 0))
  return { lat: eye.lat, lng: eye.lng, height, scale: high / 2 / Math.tan((fov * Math.PI) / 360), ...(mapMode(map) === '2d' && { within: Math.round(height * 4) }) }
}
/** A map that can be tilted has its terrain and sky from the start, and its camera's angle follows its tilt. */
export function dress(map: GlMap, clouds = true): void {
  // before the ground is first drawn: its shaders are given the air (fog.ts)
  hookFog(map, () => airOf(map))
  setTerrain(map, true)
  keepAround(map, () => eyeFor(map))
  map.setSky(sky())
  addClouds(map, clouds)
  // the haze is a setting
  let was = haze()
  const off = onSettings(() => {
    if (was === (was = haze())) return
    try { map.setSky(sky()) } catch { /* gone */ }
  })
  map.once('remove', off)
  map.on('pitch', () => fit(map))
  // in pixels, how far it is drawn is another at each zoom
  map.on('zoom', () => { if (map.getPitch() >= FULL) fit(map) })
  map.on('resize', () => fit(map))
  let times = 0
  map.on('move', () => { if (map.getPitch() < FULL && free(map) && times !== (times = farTimes(map))) fit(map) })
  // each source the style has, now and as more come
  holdDetail(map)
  map.on('styledata', () => holdDetail(map))
  // the ground is made anew as the heights' source changes (terrain.ts changed)
  map.on('terrain', () => holdGround(map))
  map.on('zoom', () => level(map))
  fit(map)
}

const glides = new WeakMap<GlMap, number>()
/** Ends a tilt or a turn that is on its way (glide). */
export const haltGlide = (map: GlMap): void => {
  cancelFrame(glides.get(map) ?? 0)
  glides.delete(map)
}
/**
 * Tilts and turns the map over a while. Not MapLibre's own easing: the map that follows a vehicle is put in its place every
 * frame, which ends that one.
 */
function glide(map: GlMap, to: { pitch: number; bearing?: number; zoom?: number | undefined }, ms: number): void {
  haltGlide(map)
  const from = { pitch: map.getPitch(), bearing: map.getBearing(), roll: map.getRoll(), zoom: map.getZoom() }
  const turn = to.bearing === undefined ? 0 : ((to.bearing - from.bearing + 540) % 360) - 180
  const start = performance.now()
  const step = (now: number) => {
    const t = Math.min(1, Math.max(0, (now - start) / ms)), k = easeInOutCubic(t)
    try {
      map.jumpTo({ pitch: from.pitch + (to.pitch - from.pitch) * k, bearing: from.bearing + turn * k, roll: from.roll * (1 - k), ...(to.zoom !== undefined && { zoom: from.zoom + (to.zoom - from.zoom) * k }) })
    } catch { return }
    if (t < 1) return void glides.set(map, nextFrame(step))
    glides.delete(map)
  }
  glides.set(map, nextFrame(step))
}
/** where a zoom by the buttons is on its way to */
const zooming = new WeakMap<GlMap, { to: number; frame: number }>()
/**
 * Zooms by whole steps, over a moment, by the bar's buttons and the keys: from where the last press is on its way to. Every frame
 * for itself and not by MapLibre's easing, which a map that follows a vehicle ends before it has begun (glide).
 */
export function zoomBy(map: GlMap, steps: number): void {
  const before = zooming.get(map)
  if (before) cancelFrame(before.frame)
  const from = map.getZoom(), to = Math.min(map.getMaxZoom(), Math.max(map.getMinZoom(), Math.round(before?.to ?? from) + steps)), start = performance.now()
  const step = (now: number) => {
    const t = Math.min(1, Math.max(0, (now - start) / 250))
    try { map.jumpTo({ zoom: from + (to - from) * easeInOutCubic(t) }) } catch { return void zooming.delete(map) }
    if (t < 1) zooming.set(map, { to, frame: nextFrame(step) })
    else zooming.delete(map)
  }
  zooming.set(map, { to, frame: nextFrame(step) })
}
/** Zoomed out past the line (farOut) a tilted map levels, and a turned one is north up; not on its own way in from there. */
export function level(map: GlMap): void {
  if (!farOut(map) || glides.has(map) || cameraOf(map).driven) return
  if (mapMode(map) === '3d') setMapMode(map, '2d')
  else if (map.getBearing() !== 0) faceNorth(map)
}
/** Turns a free view north up, at the tilt it has. */
export function faceNorth(map: GlMap): void {
  if (free(map)) glide(map, { pitch: map.getPitch(), bearing: 0 }, 700)
}
/** Tilts the map to where its free view has it at rest: level and north up for 2D, at a tilt for 3D. */
export function settle(map: GlMap): void {
  fit(map)
  if (mapMode(map) === '2d') glide(map, { pitch: 0, bearing: 0 }, 900)
  // from too far out for it, it comes in as it tilts
  else if (mapMode(map) === '3d') glide(map, { pitch: TILT, zoom: farOut(map) ? FLAT_UNDER - 1 : undefined }, 900)
}

/** Turns the map about its middle. From above, that makes it the 3D view; turned all the way down again, it is the 2D one. */
function orbit(map: GlMap, bearing: number, pitch: number): void {
  // from far out it does neither
  if (farOut(map)) return
  const to = Math.max(0, Math.min(MAX_PITCH, map.getPitch() + pitch))
  haltGlide(map)
  if (mapMode(map) === '2d' && to > 0) note(map, '3d')
  else if (mapMode(map) === '3d' && to === 0) note(map, '2d')
  map.jumpTo({ bearing: map.getBearing() + bearing, pitch: to })
}

/** A mouse's wheel turns by notches of 120; two fingers on a trackpad by anything. */
export const fromWheel = (e: WheelEvent): boolean => {
  const { wheelDeltaX = 0, wheelDeltaY = 0 } = e as WheelEvent & { wheelDeltaX?: number; wheelDeltaY?: number }
  const turned = wheelDeltaY || wheelDeltaX
  return e.deltaMode !== 0 || (turned !== 0 && turned % 120 === 0)
}

/**
 * Blender's ways of moving a view. The middle button turns it, with Shift it moves it and with Ctrl it zooms, and so does the
 * right one where that is turned on (right-button.ts); two fingers on a trackpad turn it, with Shift they move it, and a pinch or
 * Ctrl zooms. The left button moves the map and the wheel zooms, as they did. Not while the camera goes with a vehicle. A map that
 * can't be tilted has none of it (MapView.tsx): the middle button does nothing there, and two fingers zoom.
 */
export function blenderControls(map: GlMap): () => void {
  const el = map.getCanvasContainer()
  let last: { x: number; y: number } | undefined
  const down = (e: PointerEvent) => {
    if (e.button !== 1 || !free(map)) return
    e.preventDefault()
    el.setPointerCapture(e.pointerId)
    map.stop()
    last = { x: e.clientX, y: e.clientY }
  }
  const move = (e: PointerEvent) => {
    if (!last) return
    const dx = e.clientX - last.x, dy = e.clientY - last.y
    last = { x: e.clientX, y: e.clientY }
    // with the event, by which a map that follows a vehicle knows the pan for the person's (fly/map/Director.tsx)
    if (e.shiftKey) map.panBy([-dx, -dy], { animate: false }, { originalEvent: e })
    else if (e.ctrlKey || e.metaKey) map.setZoom(map.getZoom() - dy * 0.01)
    else orbit(map, dx * TURN, -dy * TURN)
  }
  const up = () => { last = undefined }
  // the middle button's own: Windows scrolls by it, Linux pastes
  const mouse = (e: MouseEvent) => { if (e.button === 1) e.preventDefault() }
  const wheel = (e: WheelEvent) => {
    if (fromWheel(e) || e.ctrlKey || e.metaKey || !readSetting(TRACKPAD, true) || !free(map)) return
    e.preventDefault()
    e.stopPropagation()
    map.stop()
    // the fingers' own way is the other than the scroll's
    if (e.shiftKey) map.panBy([e.deltaX, e.deltaY], { animate: false }, { originalEvent: e })
    else orbit(map, -e.deltaX * FINGERS, e.deltaY * FINGERS)
  }
  el.addEventListener('pointerdown', down)
  el.addEventListener('pointermove', move)
  el.addEventListener('pointerup', up)
  el.addEventListener('pointercancel', up)
  el.addEventListener('mousedown', mouse)
  el.addEventListener('auxclick', mouse)
  // before MapLibre's own, which would zoom by it
  el.addEventListener('wheel', wheel, { capture: true, passive: false })
  return () => {
    el.removeEventListener('pointerdown', down)
    el.removeEventListener('pointermove', move)
    el.removeEventListener('pointerup', up)
    el.removeEventListener('pointercancel', up)
    el.removeEventListener('mousedown', mouse)
    el.removeEventListener('auxclick', mouse)
    el.removeEventListener('wheel', wheel, { capture: true })
  }
}
