/**
 * The clouds over the map: TP's three layers (Scene/CloudField.cs, Rendering/Shaders.cs), a sheet of each round the camera
 * with weather shading, thinning out towards its edge and into the haze. They are above the vehicle, and
 * there while the camera is under them: from above, as the map is in 2D, there are none. They are the Decorative ones of the
 * Clouds setting (cloud-setting.ts) with Time of day Off: with a sun they are the sky's own (atmosphere.ts). The Realtime ones are the weather's (#renderDeck).
 */
import { MercatorCoordinate, type CustomLayerInterface, type CustomRenderMethodInput, type Map as GlMap } from 'maplibre-gl'
import {
  BufferAttribute, BufferGeometry, Camera, DataTexture, DoubleSide, ExternalTexture, GLSL3, LinearFilter, LinearMipmapLinearFilter, Matrix4, Mesh, NoBlending, PlaneGeometry, RawShaderMaterial, RedFormat, RepeatWrapping, Scene,
  UnsignedByteType, Vector2, Vector3, Vector4, WebGLRenderTarget,
} from 'three'
import { HOUR_DEFAULT, OFF } from '@tgcs/core/map3d/daylight.ts'
import {
  CLOUD_FADE, CLOUD_LAYERS, CLOUD_SEED, CLOUD_TEXTURE, cloudBase, cloudTexture, DEFAULT_DENSITY, MAX_DENSITY,
} from '@tgcs/core/map3d/clouds.ts'
import { DEG } from '@tgcs/core/util/math.ts'
import { toUtm, zoneFor } from '@tgcs/core/map3d/frame.ts'
import { multiply } from '@tgcs/core/map3d/matrix.ts'
import { fogRange, viewRadius } from '@tgcs/core/map3d/tiles.ts'
import { deckFragment, deckVertex, murkFragment, murkVertex, overFragment, overVertex, skyCloudFragment } from './weather-shaders.ts'
import { fastRef } from '../stores/index.ts'
import { onSettings, readSetting } from '../stores/settings.ts'
import { useVehicles } from '../stores/vehicles.ts'
import { rgbOf } from '../theme/tokens.ts'
import { Atmosphere, ATMOSPHERE } from './atmosphere.ts'
import { viewAltitude, viewHeight } from './camera.ts'
import { deckSeen, murkAt, SIGHT } from './deck.ts'
import { daylightOf, HOUR, litOf, partOf, timeOfDay } from './daylight.ts'
import { driftDelay } from './drift.ts'
import { cameraEye } from './eye.ts'
import { baseOf } from './poses.ts'
import { CloudMap } from './cloud-map.ts'
import { cloudKind } from './cloud-setting.ts'
import { FOG_LAYER, WeatherFog } from './fog-layer.ts'
import { haze, mayFog } from './fog-setting.ts'
import { Lightning } from './lightning.ts'
import { RainMap, weatherRain } from './rain-map.ts'
import { earthOf, earthUniforms, horizonOf, layOver } from './globe.ts'
import { groundDepthOf } from './internals.ts'
import { POLES } from './poles.ts'
import { STARS } from './stars.ts'
import type { Reading } from './weather.ts'
import { isReady, rendererOf } from './scene3d.ts'
import { mapSight, repaint } from './sight.ts'
import { GLARE, SunGlare } from './sun-glare.ts'

/** a sheet in meters east and north of the eye's place, at a height above sea level */
const vertex = `precision highp float;
in vec3 position;
uniform mat4 place;
uniform float halfSize;
uniform float z;
uniform float eyeZ;
out vec3 vPosition;
void main() {
  vPosition = vec3(position.xy * halfSize, z - eyeZ);
  gl_Position = place * vec4(position.xy * halfSize, z, 1.0);
}`
const wrap = (v: number): number => v - Math.floor(v)
/** no camera higher than this is under a cloud, in meters above sea level: the highest ground, TP's 1500 m over it, the layers and the vehicle's 1000 m */
const HIGHEST = 30_000
/** how far under a layer the camera is before it is all there, in meters */
const RISE = 900
/** how much of TP's opacity each layer has: softer over the map, by the maintainer */
const SOFT = 0.85
/** drawn again at least this often while their height still eases to the vehicle's, in ms */
const DRIFT_MS = 120

// Only populated while a live cloud forecast is selected.
/** the weather's clouds: how much of them is over the middle of the map, where they lie, and how high, over the ground and the sea */
export interface WeatherSky {
  reading: Reading; clouds: CloudMap; low: number; base: number
  /** whether rain is shown: there is cloud where it falls */
  rain: boolean
}
export const weatherSky = new WeakMap<GlMap, WeatherSky>()

class Clouds implements CustomLayerInterface {
  readonly id = 'clouds'
  readonly type = 'custom'
  readonly renderingMode = '3d'
  readonly #map: GlMap
  readonly #scene = Object.assign(new Scene(), { matrixWorldAutoUpdate: false })
  readonly #camera = new Camera()
  #sheets: Mesh<BufferGeometry, RawShaderMaterial>[] | undefined
  #base = NaN
  #deck: ReturnType<typeof deckOf> | undefined
  #height = NaN
  /** whether the deck is made for a sky by the time of day (daylight.ts) */
  #lit = false
  /** the sky by the time of day, while it is on the map */
  sky: Atmosphere | undefined
  readonly #lightning = new Lightning()
  readonly #still = matchMedia('(prefers-reduced-motion: reduce)')
  #at = 0
  #timer: ReturnType<typeof setTimeout> | undefined

  constructor(map: GlMap) {
    this.#map = map
  }
  onRemove(): void {
    clearTimeout(this.#timer)
    this.#deck?.dispose()
    for (const m of this.#sheets ?? []) {
      m.material.uniforms['noiseMap']?.value?.dispose?.()
      m.material.dispose()
    }
    this.#sheets?.[0]?.geometry.dispose()
  }
  #make(): Mesh<BufferGeometry, RawShaderMaterial>[] {
    const texture = cloudTexture(CLOUD_TEXTURE, CLOUD_SEED)
    const map = Object.assign(new DataTexture(Uint8Array.from(texture, (v) => Math.round(v * 255)), CLOUD_TEXTURE, CLOUD_TEXTURE, RedFormat, UnsignedByteType), {
      wrapS: RepeatWrapping, wrapT: RepeatWrapping, generateMipmaps: true, minFilter: LinearMipmapLinearFilter, magFilter: LinearFilter, anisotropy: 4, needsUpdate: true,
    })
    const geometry = new BufferGeometry().setAttribute('position', new BufferAttribute(new Float32Array([-1, -1, 0, 1, -1, 0, -1, 1, 0, 1, 1, 0]), 3))
    geometry.setIndex([0, 1, 2, 2, 1, 3])
    return CLOUD_LAYERS.map((l) => Object.assign(new Mesh(geometry, new RawShaderMaterial({
      // seen from under it
      glslVersion: GLSL3, vertexShader: vertex, fragmentShader: skyCloudFragment, forceSinglePass: true, transparent: true, depthWrite: false, side: DoubleSide,
      uniforms: {
        place: { value: new Matrix4() }, halfSize: { value: 1 }, z: { value: 0 }, eyeZ: { value: 0 }, noiseMap: { value: map },
        scale: { value: new Vector2(1 / l.scaleX, 1 / l.scaleY) }, offset: { value: new Vector2() },
        cover: { value: 0 }, opacity: { value: l.opacity }, fade: { value: new Vector2() }, fog: { value: new Vector2() }, fogColor: { value: new Vector3() },
      },
    })), { matrixAutoUpdate: false, frustumCulled: false }))
  }
  render(gl: WebGL2RenderingContext | WebGLRenderingContext, args: CustomRenderMethodInput): void {
    const lit = timeOfDay() !== OFF
    if (lit !== this.#lit) {
      this.#deck?.dispose()
      this.#deck = undefined
      this.#lit = lit
    }
    const weather = weatherSky.get(this.#map)
    if (weather) return this.#renderDeck(gl, args, weather)
    if (cloudKind() !== 'Decorative' || (lit && !this.sky?.unable)) return
    const map = this.#map, eye = cameraEye(map)
    // from far above there are none: the highest is a few kilometers over the ground
    if (eye.alt > HIGHEST) return
    const ground = map.queryTerrainElevation([eye.lng, eye.lat]) ?? 0
    // TP: 1500 m over the ground and 1000 m over the vehicle at least, and there by and by
    const selected = useVehicles.getState().selected, mine = selected === undefined ? undefined : fastRef(selected).current
    const base = cloudBase(ground, mine && selected !== undefined ? baseOf(selected) + mine.alt : ground)
    const now = performance.now(), dt = Math.min(1, (now - this.#at) / 1000)
    this.#at = now
    this.#base = Number.isNaN(this.#base) ? base : this.#base + (base - this.#base) * (1 - Math.exp(-dt / 3))
    // Only those the camera is under: each comes in over the last RISE meters before it, and goes as the camera rises through
    // them, so that the change between the view from above and one from the side is not a jump
    const under = CLOUD_LAYERS.map((l) => Math.min(1, Math.max(0, (this.#base + l.height - eye.alt) / RISE)))
    const over = under.map((u) => u > 0)
    if (!over.some(Boolean)) return
    this.#sheets ??= this.#make()
    // the haze the clouds go into starts and ends further off as there is less of it
    const radius = viewRadius(Math.max(1, eye.alt - ground)), far = 1 / Math.max(0.1, haze()), fog = { start: fogRange(radius).start * far, end: fogRange(radius).end * far }
    const at = MercatorCoordinate.fromLngLat([eye.lng, eye.lat], 0), meter = at.meterInMercatorCoordinateUnits()
    const place = multiply(earthOf(args).near(at.x, at.y), [meter, 0, 0, 0, 0, -meter, 0, 0, 0, 0, meter, 0, at.x, at.y, 0, 1])
    // the eye's place in meters, which the texture is laid out by: the clouds stay over the ground as the camera goes
    const { e, n } = toUtm(eye.lat, eye.lng, zoneFor(eye.lat, eye.lng))
    const time = Date.now() / 1000
    // the HUD's horizon, half way to white, as the sky's is
    const color = rgbOf('map.sky3d.horizon').map((v) => (v * 0.5 + 127.5) / 255) as [number, number, number]
    const shown: Mesh[] = []
    this.#sheets.forEach((mesh, i) => {
      if (!over[i]) return
      const l = CLOUD_LAYERS[i]!, u = mesh.material.uniforms
      ;(u['place']!.value as Matrix4).fromArray(place)
      u['halfSize']!.value = radius * CLOUD_FADE.end
      u['z']!.value = this.#base + l.height
      u['eyeZ']!.value = eye.alt
      ;(u['offset']!.value as Vector2).set(wrap((e - l.windX * time) / l.scaleX), wrap((n - l.windY * time) / l.scaleY))
      u['cover']!.value = DEFAULT_DENSITY / MAX_DENSITY
      u['opacity']!.value = l.opacity * SOFT * under[i]!
      ;(u['fade']!.value as Vector2).set(radius * CLOUD_FADE.start, radius * CLOUD_FADE.end)
      ;(u['fog']!.value as Vector2).set(fog.start, fog.end)
      ;(u['fogColor']!.value as Vector3).set(...color)
      shown.push(mesh)
    })
    // the highest first: each is seen through the ones under it
    this.#scene.children = shown.reverse()
    rendererOf(map, gl).render(this.#scene, this.#camera)
    // They drift: drawn again as the nearest that can be seen has moved by half a pixel, where nothing else has drawn the map
    // first, as a camera that moves does. Not while the map is out of sight, which is drawn as it is back
    clearTimeout(this.#timer)
    this.#timer = undefined
    const sheets = CLOUD_LAYERS.flatMap((l, i) => (over[i] ? [{ above: this.#base + l.height - eye.alt, speed: Math.hypot(l.windX, l.windY) }] : []))
    let wait = driftDelay(sheets, { pitch: map.getPitch(), roll: map.getRoll(), fov: map.getVerticalFieldOfView(), width: gl.drawingBufferWidth, height: gl.drawingBufferHeight })
    if (Math.abs(base - this.#base) > 1) wait = Math.min(wait, DRIFT_MS)
    if (Number.isFinite(wait) && mapSight(map).shown()) this.#timer = setTimeout(() => { try { repaint(map) } catch { /* gone */ } }, wait)
  }

  /**
   * The weather's clouds: one flat deck at its height above the sea, that the map goes down through and mountains stand out of. It is
   * the same from over and under it (cloud-map.ts) and for a simulated vehicle's camera (sitl/camera/clouds.ts), and all white from
   * within (deck.ts).
   */
  #renderDeck(gl: WebGL2RenderingContext | WebGLRenderingContext, args: CustomRenderMethodInput, sky: WeatherSky): void {
    const { clouds, low, base } = sky
    const map = this.#map, eye = cameraEye(map), now = performance.now()
    // a newer height is come to by and by
    this.#height = Number.isNaN(this.#height) || Math.abs(base - this.#height) < 1 ? base : this.#height + (base - this.#height) * (1 - Math.exp(-Math.min(1000, now - this.#at) / 700))
    this.#at = now
    const settling = this.#height !== base
    const c = MercatorCoordinate.fromLngLat(map.getCenter(), 0), meter = c.meterInMercatorCoordinateUnits(), e = MercatorCoordinate.fromLngLat([eye.lng, eye.lat], 0)
    const wide = Math.max(map.getContainer().clientWidth, map.getContainer().clientHeight) / (512 * 2 ** map.getZoom())
    // Straight from above the view goes down to the ground, also over a vehicle that is over the clouds: zoomed in, they are out of the way
    const tilted = Math.min(1, map.getPitch() / 25), middle = map.getCenterElevation(), floor = tilted < 1 ? Math.min(middle, map.queryTerrainElevation(map.getCenter()) ?? middle) : middle
    const seen = floor + (middle - floor) * tilted + viewHeight(map) - this.#height, under = this.#height - eye.alt
    const shown = deckSeen(under, seen, low, tilted)
    // the ice far over them is only seen in the sky
    const veiled = Math.min(1, Math.max(0, under / RISE))
    if (shown > 0 || veiled > 0) {
      const deck = this.#deck ??= deckOf(this.#lit), u = deck.material.uniforms
      // all of the view from above, and as far as the ground is drawn from the side
      const radius = viewRadius(Math.max(1, eye.alt - map.getCenterElevation()))
      // The view is as wide as that at its middle, which is at the height of a vehicle it goes with: clouds far under one have more of it
      const down = Math.max(0, map.getCenterElevation() - this.#height), times = 1 + down / Math.max(1, eye.alt - map.getCenterElevation())
      const earth = earthOf(args)
      const reach = Math.max(horizonOf(earth, { x: e.x, y: e.y, alt: eye.alt }, c), 1.6 * wide * times + down * Math.tan(Math.min(60, map.getPitch()) * DEG) * meter, tilted < 1 ? 0 : (under > 0 ? Math.max(radius, HORIZON) : radius * CLOUD_FADE.end) * meter)
      // in units of its reach, as the graphics card's numbers are short
      layOver(u, earth, c.x, c.y, 0, reach)
      u.reach.value = 1
      u.bend.value = under > 0 ? reach / meter / (2 * EARTH) : 0
      const noon = (c.y < 0.5 ? 150 : 30) * DEG, up = SUN * DEG
      u.sun.value.set(Math.sin(noon) * Math.cos(up), -Math.cos(noon) * Math.cos(up), Math.sin(up), reach / meter)
      if (this.#lit) {
        const { light, clouds: tint } = daylightOf(map, haze(), viewAltitude(map)), part = litOf(map)
        u.tint.value.set(...partOf(tint, part))
        u.lit.value = part
        if (part > 0) u.sun.value.set(light.dir[0], -light.dir[1], light.dir[2], reach / meter)
      }
      u.height.value = this.#height * meter / reach
      // the last two rows of the matrix are the depth and w: the one is a line of the other
      const m = earth.near(c.x, c.y), row = (i: number) => [m[i]!, m[i + 4]!, m[i + 8]!] as const, z = row(2), into = row(3)
      const slope = z.reduce((sum, v, i) => sum + v * into[i]!, 0) / into.reduce((sum, v) => sum + v * v, 0), ground = groundDepthOf(map)
      if (ground && deck.ground.sourceTexture !== ground) u.groundDepth.value = deck.ground = new ExternalTexture(ground)
      u.depths.value.set(slope, m[14]! - slope * m[15]!, Math.min(SOFT_EDGE, low * 0.4) * meter / reach, ground ? hillsAt(1 / (512 * 2 ** map.getZoom() * meter)) : 0)
      deck.murk.visible = ground !== undefined && murkAt(under) * tilted > 0
      u.murk.value = murkAt(under) * tilted
      u.dims.value = 1 / (Math.hypot(...into) * meter * SIGHT)
      u.eye.value.set((e.x - Math.round(e.x - c.x) - c.x) / reach, (e.y - c.y) / reach, eye.alt * meter / reach)
      u.high.value = Math.max(VEIL, this.#height + 1500) * meter / reach
      u.veiled.value = veiled
      u.strength.value = shown
      const range = fogRange(radius), far = 1 / Math.max(0.1, haze())
      // From high over them the look goes through thin air: what is under the view is clear from any height, and the haze is far off.
      const above = Math.max(0, -under)
      u.fog.value.set(Math.max(range.start * far, 3 * above) * meter / reach, Math.max(range.end * far, 9 * above) * meter / reach, tilted)
      u.fogColor.value.set(...(rgbOf('map.sky3d.horizon').map((v) => (v * 0.5 + 127.5) / 255) as [number, number, number]))
      clouds.lay(u, c.x, c.y, reach, now, earth.turned > 0)
      const rain = weatherRain.get(map)
      if (rain) rain.lay(u, c.x, c.y, reach)
      else u.heard.value.set(0, 0, 0)
      u.raining.value = sky.rain ? 1 : 0
      const { flash, again } = this.#still.matches ? {} : this.#lightning.at(clouds.pictures(), c.x, c.y, reach * 0.8, now, rain?.storms())
      // some 25 km of cloud light up, and never too little to be seen
      if (flash) u.flash.value.set((flash.x - c.x - Math.round(flash.x - c.x)) / reach, (flash.y - c.y) / reach, Math.max(25_000 * meter / reach, 0.05), flash.light)
      else u.flash.value.w = 0
      clearTimeout(this.#timer)
      if (again !== undefined) this.#timer = setTimeout(() => { try { repaint(map) } catch { /* gone */ } }, again)
      const renderer = rendererOf(map, gl)
      deck.picture.setSize(Math.ceil(gl.drawingBufferWidth / COARSE), Math.ceil(gl.drawingBufferHeight / COARSE))
      u.pixels.value.set(deck.picture.width, deck.picture.height)
      renderer.setRenderTarget(deck.picture)
      if (!isReady(map, renderer, deck.scene, this.#camera)) return renderer.setRenderTarget(null)
      renderer.setClearColor(0, 0)
      renderer.clear()
      renderer.render(deck.scene, this.#camera)
      renderer.setRenderTarget(null)
      renderer.render(deck.over, this.#camera)
    }
    // it stands still: drawn again only while something of it changes
    if (settling || clouds.coming(now)) repaint(map)
  }
}

/** how many of the screen's pixels each way are one of the clouds' */
const COARSE = 2
/** how far the clouds go from under them, in meters: down to the horizon, the Earth being round */
const HORIZON = 160_000, EARTH = 6_371_000
/** how high the sun is, in degrees, southeast or northeast: the simulated cameras' (sitl/camera/renderer.ts) */
const SUN = 40
/** how far from the ground they are all there, in meters, and low clouds sooner: a hill goes into them softly, as in a simulated camera's picture */
const SOFT_EDGE = 120
/**
 * How much of a hill stands out of the clouds, 0..1, by the meters a pixel of the map is: from far out they lie over the
 * mountains too, as the satellites see them. There a flat deck was left in the valleys alone, as rivers.
 */
export const hillsAt = (each: number): number => {
  const t = Math.min(1, Math.max(0, Math.log2(each / 18) / Math.log2(50 / 18)))
  return 1 - t * t * (3 - 2 * t)
}
/** where the ice high over the clouds is, in meters */
const VEIL = 8000
function deckOf(lit: boolean) {
  const uniforms = {
    tint: { value: new Vector3(1, 1, 1) }, lit: { value: 0 },
    ...earthUniforms(), reach: { value: 1 }, height: { value: 0 }, bend: { value: 0 }, sun: { value: new Vector4() }, groundDepth: { value: null as ExternalTexture | null }, pixels: { value: new Vector2() }, depths: { value: new Vector4() }, eye: { value: new Vector3() }, strength: { value: 0 }, high: { value: 0 }, veiled: { value: 0 }, flash: { value: new Vector4() },
    fog: { value: new Vector3() }, fogColor: { value: new Vector3() }, ...CloudMap.uniforms(), ...RainMap.uniforms(), raining: { value: 0 }, grain: { value: 1 / COARSE }, murk: { value: 0 }, dims: { value: 0 },
  }
  const material = Object.assign(new RawShaderMaterial({ glslVersion: GLSL3, vertexShader: deckVertex, fragmentShader: deckFragment, ...(lit && { defines: { DAYLIGHT: 1 } }), forceSinglePass: true, blending: NoBlending, depthTest: false, depthWrite: false, side: DoubleSide }), { uniforms })
  const geometry = new PlaneGeometry(2, 2, 128, 128)
  const mesh = Object.assign(new Mesh(geometry, material), { frustumCulled: false })
  const scene = new Scene()
  scene.add(mesh)
  const inThem = new RawShaderMaterial({ glslVersion: GLSL3, vertexShader: murkVertex, fragmentShader: murkFragment, ...(lit && { defines: { DAYLIGHT: 1 } }), uniforms, transparent: true, premultipliedAlpha: true, depthTest: false, depthWrite: false })
  const sheet = new PlaneGeometry(2, 2), murk = Object.assign(new Mesh(sheet, inThem), { frustumCulled: false, renderOrder: 1 })
  scene.add(murk)
  const picture = new WebGLRenderTarget(1, 1, { depthBuffer: false })
  const laid = new RawShaderMaterial({ glslVersion: GLSL3, vertexShader: overVertex, fragmentShader: overFragment, uniforms: { picture: { value: picture.texture }, depth: { value: 0 } }, transparent: true, premultipliedAlpha: true, depthTest: false, depthWrite: false })
  const over = new Scene()
  over.add(Object.assign(new Mesh(sheet, laid), { frustumCulled: false }))
  return { scene, material, murk, picture, over, ground: new ExternalTexture(), dispose: () => { for (const d of [material, geometry, inThem, picture, laid, sheet]) d.dispose() } }
}

const maps = new WeakSet<GlMap>()
/** what else is drawn at a height, in MapLibre's own picture: seen before the clouds, so drawn after them */
export const OVER = ['vehicle-models', 'scene-3d']
/**
 * What is to be moved so that the weather lies in its order right under the first of OVER, or last of all: the ground round the poles, the sky and the air
 * before the ground, the clouds' shadows on it, the clouds, the fog before them, the rain, the wind over them, and the sun's glare over all of it.
 * Imagery that is loaded or exchanged goes on top of them otherwise.
 */
export function outOfPlace(order: readonly string[]): { ids: string[]; before: string | undefined } | undefined {
  const before = order.find((id) => OVER.includes(id)), has = (id: string) => order.filter((o) => o === id)
  const some = (name: string) => order.filter((id) => id.startsWith(name))
  const ids = [...has(POLES), ...has(ATMOSPHERE), ...has(STARS), ...some('shadows-'), ...has('clouds'), ...has(FOG_LAYER), ...some('rain-'), ...has('wind'), ...has(GLARE)]
  const end = before === undefined ? order.length : order.indexOf(before)
  return ids.every((id, i) => order[end - ids.length + i] === id) ? undefined : { ids, before }
}
/**
 * The map's clouds. The weather's layers are kept over everything that lies on the ground and under what else is drawn at a
 * height: MapLibre draws its haze over all that comes before the last layer on the ground, the clouds with it, and what is
 * nearer than the clouds is drawn after them. `own`: whether it has clouds at all.
 */
export function addClouds(map: GlMap, own = true): void {
  if (maps.has(map)) return
  maps.add(map)
  const clouds = own ? new Clouds(map) : undefined
  const place = () => {
    try {
      if (clouds && !map.getLayer(clouds.id)) map.addLayer(clouds)
      // Off: not there at all
      const has = map.getLayer(ATMOSPHERE) !== undefined, wanted = own && timeOfDay() !== OFF
      if (wanted && !has) {
        const sky = clouds!.sky = new Atmosphere(map)
        map.addLayer(sky)
        map.addLayer(new SunGlare(map, sky))
      } else if (has && !wanted) for (const id of [GLARE, ATMOSPHERE]) if (map.getLayer(id)) map.removeLayer(id)
      const fog = map.getLayer(FOG_LAYER) !== undefined, thick = own && mayFog()
      if (thick && !fog) map.addLayer(new WeatherFog(map, () => clouds!.sky))
      else if (fog && !thick) map.removeLayer(FOG_LAYER)
      const wrong = outOfPlace(map.getLayersOrder())
      for (const id of wrong?.ids ?? []) map.moveLayer(id, wrong!.before)
    } catch { /* the map is gone, or between two styles */ }
  }
  place()
  // other layers come and go with the screen's parts
  map.on('styledata', place)
  if (!own) return
  // as Map Settings has it, at once: nothing else may draw the map for a while
  const chosen = () => [cloudKind(), mayFog(), timeOfDay(), readSetting(HOUR, HOUR_DEFAULT)].join()
  let was = chosen()
  const off = onSettings(() => {
    if (was === (was = chosen())) return
    place()
    try { repaint(map) } catch { /* gone */ }
  })
  map.once('remove', off)
}
