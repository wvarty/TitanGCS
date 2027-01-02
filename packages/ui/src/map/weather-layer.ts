import { MercatorCoordinate, type CustomLayerInterface, type Map as GlMap } from 'maplibre-gl'
import {
  Camera, DataTexture, DataUtils, DoubleSide, GLSL3, GreaterDepth, HalfFloatType, InstancedBufferAttribute, InstancedBufferGeometry, LinearFilter,
  Mesh, NoBlending, PlaneGeometry, RawShaderMaterial, RedFormat, RGBAFormat, Scene, Vector2, Vector3, WebGLRenderTarget,
} from 'three'
import { dotnetRandom } from '@tgcs/core/map3d/clouds.ts'
import { cameraEye } from './eye.ts'
import { earthOf, earthUniforms, horizonOf, layOver } from './globe.ts'
import { isReady, rendererOf } from './scene3d.ts'
import { CloudMap } from './cloud-map.ts'
import { RainMap, rainSeen } from './rain-map.ts'
import { Relief } from './relief.ts'
import { repaint } from './sight.ts'
import type { WeatherSky } from './clouds.ts'
import { vector, type Field } from './weather.ts'
import { floorVertex, overFragment, overVertex, sheetFragment, sheetVertex, trailFragment, trailVertex } from './weather-shaders.ts'

const half = DataUtils.toHalfFloat
function texture(size: number, channels: 1 | 4) {
  const pixels = new Uint16Array(size * size * channels)
  const image = new DataTexture(pixels, size, size, channels === 1 ? RedFormat : RGBAFormat, HalfFloatType)
  image.magFilter = image.minFilter = LinearFilter
  image.needsUpdate = true
  return { pixels, image }
}

/** the ground's points each way, and how many of the screen's pixels each way are one of the shadows', which are soft */
const POINTS = 65, COARSE = 2

/** how much of a texture is once around the world, 0 for one of less than that */
const worldIn = (span: number) => (span >= 1 ? 1 / span : 0)

function ribbons(count: number, segments: number) {
  const geometry = new InstancedBufferGeometry()
  const strip = new PlaneGeometry(1, 1, segments, 1)
  geometry.setIndex(strip.index)
  geometry.setAttribute('position', strip.getAttribute('position'))
  const random = dotnetRandom(101 + segments)
  geometry.setAttribute('seed', new InstancedBufferAttribute(Float32Array.from({ length: count * 4 }, random), 4))
  geometry.instanceCount = count
  return geometry
}

// TP Scene/CloudField.cs and Rendering/Shaders.cs supply the tileable density
// pattern. The field and the particles use the same local Mercator frame.
/**
 * What of the weather lies on the ground: the clouds' shadows, or the rain, in a radar's colors and falling. They are two layers, as
 * the shadows are under the clouds, and the rain is over them, the same with clouds and without.
 */
/** How high the plane is that stands for the ground by the camera: at the ground under it, and under the camera itself whatever the ground is said to be. */
export const floorUnder = (ground: number | null, eye: number): number => Math.min(ground ?? 0, eye - 1)
export function weatherLayer(map: GlMap, id: string, { grid, rows }: Field, of: { sky: WeatherSky } | { radar: RainMap | undefined }): CustomLayerInterface {
  const sky = 'sky' in of ? of.sky : undefined, radar = 'sky' in of ? undefined : of.radar
  const flow = texture(grid.size, 4), rain = texture(grid.size, 1), ground = new Relief(map, POINTS)
  rows.forEach((r, i) => {
    const v = vector(r)
    flow.pixels.set([half(v.x), half(v.y), half(r.cloud / 100), 0], i * 4)
    rain.pixels[i] = half(r.rain * 60 / r.minutes)
  })
  const lying = new Scene(), scene = new Scene(), camera = new Camera()
  const wet = !sky && (radar !== undefined || rows.some(r => r.rain > 0))
  const uniforms = {
    ...earthUniforms(), screen: { value: new Vector2() }, seconds: { value: 0 }, grid: { value: new Vector3() },
    ground: { value: ground.texture }, groundAt: { value: new Vector3() }, rise: { value: new Vector2() }, flow: { value: flow.image }, rainMap: { value: rain.image },
    around: { value: new Vector2(worldIn(grid.step * grid.size), 0) }, sun: { value: new Vector2() }, ...CloudMap.uniforms(), ...RainMap.uniforms(),
    anchor: { value: new Vector2() }, colored: { value: 1 }, lift: { value: 0 }, tilt: { value: 0 }, under: { value: 0 },
    enabled: { value: new Vector3(1, +!!sky, +wet) },
  }
  const gone: { dispose(): void }[] = [ground, rain.image, flow.image]
  function add(to: Scene, geometry: PlaneGeometry | InstancedBufferGeometry, material: RawShaderMaterial) {
    material.forceSinglePass = true
    to.add(Object.assign(new Mesh(geometry, material), { frustumCulled: false }))
    gone.push(geometry, material)
  }
  // What lies on the ground, the clouds' shadows and the rain's colors, is drawn in a picture of its own, with its own depth, and
  // laid over all of the ground: its few points are not the ground's, and drawn into it they went through every hill.
  const lies = sky !== undefined || wet, picture = new WebGLRenderTarget(1, 1), over = new Scene()
  gone.push(picture)
  const laid = new RawShaderMaterial({
    glslVersion: GLSL3, vertexShader: overVertex, fragmentShader: overFragment, uniforms: { picture: { value: picture.texture }, depth: { value: 0.999999 } },
    transparent: true, premultipliedAlpha: true, depthWrite: false, depthFunc: GreaterDepth,
  })
  // A camera that is low is as low as that ground, which is a little over the real one, or under it: what is by the camera had no shade then.
  // There it is that of a plane under the camera
  const ofGround = { uniforms, glslVersion: GLSL3, fragmentShader: sheetFragment, side: DoubleSide, blending: NoBlending } as const
  add(lying, new PlaneGeometry(1, 1, 2 * (POINTS - 1), 2 * (POINTS - 1)), new RawShaderMaterial({ ...ofGround, vertexShader: sheetVertex }))
  add(lying, new PlaneGeometry(1, 1), new RawShaderMaterial({ ...ofGround, vertexShader: floorVertex }))
  add(over, new PlaneGeometry(2, 2), laid)
  if (wet) add(scene, ribbons(5800, 1), new RawShaderMaterial({ uniforms, glslVersion: GLSL3, vertexShader: trailVertex, fragmentShader: trailFragment, depthWrite: false, side: DoubleSide, transparent: true }))

  let timer: ReturnType<typeof setTimeout> | undefined
  const faded = matchMedia('(prefers-reduced-motion: reduce)')
  return {
    id, type: 'custom', renderingMode: '3d',
    render(gl, args) {
      if (!lies) return
      const now = performance.now()
      const c = MercatorCoordinate.fromLngLat(map.getCenter(), map.getCenterElevation())
      const world = 512 * 2 ** map.getZoom()
      const size = Math.max(map.getCanvas().clientWidth, map.getCanvas().clientHeight, 800)
      // Keep the particle lattice fixed to the ground between zoom levels.
      const eye = cameraEye(map), under = MercatorCoordinate.fromLngLat([eye.lng, eye.lat]), earth = earthOf(args)
      const scale = 2 ** Math.ceil(Math.log2(2 * Math.max(size / world, horizonOf(earth, { x: under.x, y: under.y, alt: eye.alt }, c))))
      const x = c.x - Math.round(c.x - grid.left - (grid.size - 1) * grid.step / 2)
      const span = grid.step * grid.size
      const u = uniforms
      u.grid.value.set(((x - grid.left) / grid.step + .5) / grid.size, ((c.y - grid.top) / grid.step + .5) / grid.size, scale / span)
      if (Math.abs(u.grid.value.x - .5) > .5 || Math.abs(u.grid.value.y - .5) > .5) return
      layOver(u, earth, c.x, c.y, c.z, scale)
      u.anchor.value.set(c.x / scale % 1, c.y / scale % 1)
      u.screen.value.set(map.getCanvas().clientWidth, map.getCanvas().clientHeight)
      u.tilt.value = Math.sin(map.getPitch() * Math.PI / 180)
      // Fade the overview into the sky as the horizon appears. In chase
      // and FPV the ground should only receive the cloud shadows.
      const horizon = map.getPitch() + map.getVerticalFieldOfView() / 2 - 90
      u.enabled.value.x = Math.max(0, Math.min(1, (.25 * map.getVerticalFieldOfView() - horizon) / 20))
      radar?.lay(u, c.x, c.y, scale)
      const seen = rainSeen(map.getPitch(), earth.turned)
      u.colored.value = seen.colors
      if (sky) {
        sky.clouds.lay(u, c.x, c.y, scale, now, earth.turned > 0)
        // the sun is in the northwest, as on the clouds, and half way up
        u.sun.value.set(.6, .8).multiplyScalar(sky.low * c.meterInMercatorCoordinateUnits() / scale)
      }
      u.lift.value = (.001 + .003 * u.tilt.value) * (1 - .95 * earth.turned)
      u.seconds.value = faded.matches ? 0 : now / 1000
      // Terrain reads are bounded and never per particle.
      const meter = c.meterInMercatorCoordinateUnits(), looking = ground.update(c.x, c.y, scale / 2)
      u.groundAt.value.set(...ground.place(c.x, c.y, scale))
      u.rise.value.set(meter / scale, c.z / scale)
      u.under.value = (floorUnder(map.queryTerrainElevation([eye.lng, eye.lat]), eye.alt) * meter - c.z) / scale
      const renderer = rendererOf(map, gl)
      picture.setSize(Math.ceil(gl.drawingBufferWidth / COARSE), Math.ceil(gl.drawingBufferHeight / COARSE))
      renderer.setRenderTarget(picture)
      if (!isReady(map, renderer, lying, camera)) return renderer.setRenderTarget(null)
      renderer.setClearColor(0, 0)
      renderer.clear()
      renderer.render(lying, camera)
      renderer.setRenderTarget(null)
      // a flat map has no depth, and nothing that could be before what lies on it
      laid.depthTest = map.getTerrain() !== null
      renderer.render(over, camera)
      const falls = wet && seen.falls
      if (falls && isReady(map, renderer, scene, camera)) renderer.render(scene, camera)
      if (looking) repaint(map)
      // MapLibre coalesces requests from the vehicle, controls and weather.
      if (!faded.matches && falls && !timer) {
        timer = setTimeout(() => {
          timer = undefined
          repaint(map)
        }, 33)
      }
    },
    onRemove() {
      clearTimeout(timer)
      for (const each of gone) each.dispose()
    },
  }
}
