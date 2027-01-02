/**
 * The ground round the poles of a globe. Mercator's map, and so all imagery, ends at 85 degrees: MapLibre draws the last row of its
 * pictures on from there to the pole, which is a star of streaks. Over it lies the color of that row, evened out towards the pole.
 */
import type { CustomLayerInterface, Map as GlMap } from 'maplibre-gl'
import { BufferAttribute, BufferGeometry, Camera, DataTexture, DoubleSide, GLSL3, LinearFilter, Matrix4, Mesh, RawShaderMaterial, RepeatWrapping, Scene, Sphere, Vector2, Vector3, Vector4, type IUniform } from 'three'
import type { MapProvider } from '@tgcs/core/api/services.ts'
import { MAX_LATITUDE } from '@tgcs/core/util/mercator.ts'
import { tileUrl } from '../stores/browser.ts'
import { amount, useTokens } from '../theme/tokens.ts'
import { AIR_OVER, airValues } from './fog.ts'
import { earthOf } from './globe.ts'
import { isReady, rendererOf } from './scene3d.ts'
import { repaint } from './sight.ts'
import { airOf } from './sky.ts'

/** how many colors there are once round a pole, and from the imagery's end to it */
export const ROUND = 128, IN = 32
/** the zoom of the pictures the colors are from, as everyone else counts it, and how many of their rows are looked at */
const ZOOM = 2, ROWS = 6
/** the cap comes in over the last of the imagery, from this latitude on */
const FROM = 84.5

/**
 * The colors of a cap, from the imagery's end, the first row, to the pole, the last: those of the edge where it meets it, and less
 * and less of their differences further in, as heat spreads over a disc (Poisson's integral). `edge`: once round, three numbers each.
 */
export function capOf(edge: Float32Array): Uint8Array<ArrayBuffer> {
  const round = edge.length / 3, out = new Uint8Array(round * IN * 4)
  for (let k = 0; k < IN; k++) {
    const r = 1 - k / (IN - 1), weights = Array.from({ length: round }, (_, i) => (k === 0 ? +(i === 0) : (1 - r * r) / (1 - 2 * r * Math.cos(2 * Math.PI * i / round) + r * r)))
    const all = weights.reduce((a, b) => a + b, 0)
    for (let x = 0; x < round; x++) {
      const at = (k * round + x) * 4
      for (let c = 0; c < 3; c++) out[at + c] = Math.round(weights.reduce((sum, w, i) => sum + w * edge[((x + i) % round) * 3 + c]!, 0) / all)
      out[at + 3] = 255
    }
  }
  return out
}

type Pole = 'north' | 'south'
/** The colors along the imagery's end at a pole, west to east from 180 degrees; none where it has no pictures there. */
async function edgeOf(p: MapProvider, pole: Pole, signal: AbortSignal): Promise<Float32Array | undefined> {
  const z = Math.max(ZOOM, p.minZoom ?? 0), many = 2 ** z, side = ROUND / many, b = p.bounds
  if (side < 1 || p.maxZoom < z || (b && (b.west > -180 || b.east < 180 || (pole === 'north' ? b.north < 85 : b.south > -85)))) return undefined
  const canvas = new OffscreenCanvas(ROUND, ROWS), g = canvas.getContext('2d', { willReadFrequently: true })!
  g.imageSmoothingQuality = 'high'
  for (const [i, id] of (p.layers?.length ? p.layers : [p.id]).entries()) {
    const pictures = await Promise.all(Array.from({ length: many }, async (_, x) => {
      const got = await fetch(tileUrl(id, z, x, pole === 'north' ? 0 : many - 1), { signal })
      return got.ok ? createImageBitmap(await got.blob()) : undefined
    }))
    // what lies over a map's first pictures, names and roads, may have none there
    if (i === 0 && pictures.includes(undefined)) return undefined
    pictures.forEach((picture, x) => {
      if (!picture) return
      const rows = ROWS * picture.height / 256
      g.drawImage(picture, 0, pole === 'north' ? 0 : picture.height - rows, picture.width, rows, x * side, 0, side, ROWS)
      picture.close()
    })
  }
  const { data } = g.getImageData(0, 0, ROUND, ROWS), edge = new Float32Array(ROUND * 3)
  for (let i = 0; i < data.length; i += 4) {
    if (data[i + 3]! < 255) return undefined
    for (let c = 0; c < 3; c++) edge[(i / 4 % ROUND) * 3 + c]! += data[i + c]! / ROWS
  }
  return edge
}

const vertex = `precision highp float;
in vec2 position; // degrees east, and of latitude from the equator
uniform mat4 sphere;
uniform vec4 facing;
uniform float pole;
out vec3 spot;
out float front, lat;
out highp vec2 v_tgcs_fog;
void main() {
  float a = radians(position.x), l = radians(position.y);
  vec3 s = vec3(sin(a)*cos(l),pole*sin(l),cos(a)*cos(l));
  spot = s;
  lat = position.y;
  front = dot(s,facing.xyz)+facing.w;
  gl_Position = sphere*vec4(s,1.);
  v_tgcs_fog = vec2(gl_Position.w,0.);
}`
const fragment = `precision highp float;
in vec3 spot;
in float front, lat;
uniform sampler2D colors;
uniform vec3 tone; // the imagery's saturation, contrast and brightness, as MapLibre has them
uniform float turned;
in highp vec2 v_tgcs_fog;
uniform highp vec4 u_tgcs_fog;
uniform vec4 u_tgcs_fog_color;
uniform highp vec2 u_tgcs_edge;
out vec4 fragColor;
void main() {
  if (front < 0.) discard;
  float far = clamp((lat-${MAX_LATITUDE.toFixed(4)})/${(90 - MAX_LATITUDE).toFixed(4)},0.,1.);
  vec3 c = texture(colors,vec2(atan(spot.x,spot.z)/6.28318531+.5,(far*${(IN - 1).toFixed(1)}+.5)/${IN.toFixed(1)})).rgb;
  c += (dot(c,vec3(1./3.))-c)*tone.x;
  fragColor = vec4(clamp(((c-.5)*tone.y+.5)*tone.z,0.,1.),1.);
  ${AIR_OVER}
  float there = smoothstep(${FROM.toFixed(2)},${(MAX_LATITUDE - 0.05).toFixed(4)},lat)*turned;
  fragColor *= there;
}`

/** a ring of it for each half a degree, all the way round */
function capShape(): BufferGeometry {
  const ACROSS = 96, rings = Math.round((90 - FROM) * 2), at = new Float32Array((ACROSS + 1) * (rings + 1) * 2), index: number[] = []
  for (let r = 0, i = 0; r <= rings; r++) for (let x = 0; x <= ACROSS; x++, i++) {
    at.set([x / ACROSS * 360 - 180, FROM + r / 2], i * 2)
    if (r < rings && x < ACROSS) index.push(i, i + 1, i + ACROSS + 1, i + 1, i + ACROSS + 2, i + ACROSS + 1)
  }
  return Object.assign(new BufferGeometry().setAttribute('position', new BufferAttribute(at, 2)).setIndex(index), { boundingSphere: new Sphere() })
}

export const POLES = 'poles'
class Poles implements CustomLayerInterface {
  readonly id = POLES
  readonly type = 'custom'
  readonly renderingMode = '3d'
  readonly #map: GlMap
  readonly #camera = new Camera()
  readonly #scene = new Scene()
  readonly #shared = { sphere: { value: new Matrix4() }, facing: { value: new Vector4() }, tone: { value: new Vector3() }, turned: { value: 0 }, u_tgcs_fog: { value: new Vector4() }, u_tgcs_fog_color: { value: new Vector4() }, u_tgcs_edge: { value: new Vector2() } } satisfies Record<string, IUniform>
  readonly #caps: Record<Pole, { mesh: Mesh<BufferGeometry, RawShaderMaterial>; colors: DataTexture }>
  #asking: AbortController | undefined
  constructor(map: GlMap) {
    this.#map = map
    const shape = capShape()
    const cap = (pole: number) => {
      const colors = new DataTexture(new Uint8Array(ROUND * IN * 4), ROUND, IN)
      colors.minFilter = colors.magFilter = LinearFilter
      colors.wrapS = RepeatWrapping
      colors.needsUpdate = true
      const material = new RawShaderMaterial({
        uniforms: { ...this.#shared, pole: { value: pole }, colors: { value: colors } }, glslVersion: GLSL3, vertexShader: vertex, fragmentShader: fragment,
        transparent: true, premultipliedAlpha: true, depthTest: false, depthWrite: false, side: DoubleSide, forceSinglePass: true,
      })
      const mesh = Object.assign(new Mesh(shape, material), { frustumCulled: false, matrixAutoUpdate: false, visible: false })
      this.#scene.add(mesh)
      return { mesh, colors }
    }
    this.#caps = { north: cap(1), south: cap(-1) }
  }
  /** Takes its colors from another map's pictures. */
  paint(p: MapProvider): void {
    this.#asking?.abort()
    const { signal } = this.#asking = new AbortController()
    for (const pole of ['north', 'south'] as const) {
      const { mesh, colors } = this.#caps[pole]
      mesh.visible = false
      edgeOf(p, pole, signal).then((edge) => {
        if (!edge || signal.aborted) return
        ;(colors.image.data as Uint8Array).set(capOf(edge))
        colors.needsUpdate = true
        mesh.visible = true
        repaint(this.#map)
      }, () => { /* not there, or another map was chosen */ })
    }
  }
  render(gl: WebGLRenderingContext | WebGL2RenderingContext, args: Parameters<CustomLayerInterface['render']>[1]): void {
    const earth = earthOf(args), { north, south } = this.#caps
    if (!earth.round || !(north.mesh.visible || south.mesh.visible)) return
    const renderer = rendererOf(this.#map, gl), u = this.#shared
    if (!isReady(this.#map, renderer, this.#scene, this.#camera)) return
    u.sphere.value.fromArray(earth.round)
    u.facing.value.fromArray(earth.facing)
    u.turned.value = earth.turned
    const s = amount('map.imagery.saturation'), c = amount('map.imagery.contrast')
    u.tone.value.set(s > 0 ? 1 - 1 / (1.001 - s) : -s, c > 0 ? 1 / (1 - c) : 1 + c, amount('map.imagery.brightness'))
    // the same air is over it as over the ground about it
    const air = airValues(this.#map.getTerrain() ? airOf(this.#map) : undefined)
    u.u_tgcs_fog.value.set(...air.fog)
    u.u_tgcs_fog_color.value.set(...air.color)
    u.u_tgcs_edge.value.set(...air.edge)
    renderer.render(this.#scene, this.#camera)
  }
  /** As the map goes. Not as the layer does: it comes back with the next style. */
  stop(): void {
    this.#asking?.abort()
    for (const { mesh, colors } of Object.values(this.#caps)) {
      mesh.geometry.dispose()
      mesh.material.dispose()
      colors.dispose()
    }
  }
}

const maps = new WeakMap<GlMap, Poles>()
/** Puts them on a map that tilts. They are drawn only on a globe, and clouds.ts outOfPlace has them right over the imagery. */
export function addPoles(map: GlMap): void {
  const poles = new Poles(map), add = () => { try { if (!map.getLayer(POLES)) map.addLayer(poles) } catch { /* gone, or between two styles */ } }
  maps.set(map, poles)
  add()
  map.on('styledata', add)
  const off = useTokens.subscribe(() => { repaint(map) })
  map.once('remove', () => {
    off()
    poles.stop()
  })
}
export const paintPoles = (map: GlMap, p: MapProvider): void => { maps.get(map)?.paint(p) }
