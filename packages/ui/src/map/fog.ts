/**
 * The air between the eye and the ground, in every view: what is far keeps less of its own light, blue first, and has the sky's
 * in its place, as the SITL camera's ground has it (sitl/camera/shaders.ts). The air thins with height, by e every
 * `Air.invHeight`, so that how much of it lies between is the mean of its thickness along the way: looking down from far up
 * there is little, looking level near the ground there is much, and hills stand out of it. It goes only by where the eye is,
 * so it is the same however the camera is turned, and needs nothing of the view it is in. By the maintainer, in place of
 * MapLibre's haze, which goes from the middle of its view to a far end it takes from the camera's tilt (6.22
 * mercator_camera_math fogMatrix): with a nose that went up and down it slid over the ground and hid the hills and showed them.
 *
 * MapLibre has no way in to its ground's drawing, so its two shaders (6.22 terrain.vertex.glsl, terrain.fragment.glsl) are given
 * a few more lines as they are handed to WebGL, on the context the map and this app's layers share, and the air's measures as
 * the ground's program is put to use. A MapLibre whose shaders read otherwise is left as it is: the ground then has no haze, and
 * nothing else changes (fog.test.ts holds the text).
 *
 * The sky's shader gets the same way in (skyUnder): MapLibre's sky ends at a line, where it takes the ground to end, and leaves
 * what is under that line to the ground. Where the ground ends before it, the map's dark background showed between the two.
 */
import type { Map as GlMap } from 'maplibre-gl'
import { DIMS } from './air.ts'
import { SKY, TERRAIN } from './internals.ts'

/** The air as it is now: its color 0 to 1, meters in one of the map's own units, 1 / meters through which sea level's air dims by e, 1 / meters over which it thins by e, and the eye's height, meters above sea level. */
export interface Air { color: readonly [number, number, number]; metersPerUnit: number; invReach: number; invHeight: number; eye: number; /** where the map stops drawing the ground, in its own units: the air is whole there, and its edge not seen */ far: number; /** how much of it there is, 0..1: the light of a time of day has its own (atmosphere.ts) */ amount: number; /** how much of its color is under the sky's line where no ground is drawn, 0..1: none from above, where there is no sky */ under: number }
/** the share of the way to the ground's far edge from which the ground goes into the air's color, whole at the edge */
export const EDGE_FROM = 0.55, EDGE_TO = 0.97

/** A vertex shader of the ground's with the eye's distance (the clip's w, in the map's own units) and the height of each point, in meters. */
export const fogVertex = (source: string): string | undefined =>
  source.includes(TERRAIN.vertexOut) && source.includes(TERRAIN.vertexEnd)
    ? source.replace(TERRAIN.vertexOut, `${TERRAIN.vertexOut}out highp vec2 v_tgcs_fog;`).replace(TERRAIN.vertexEnd, `${TERRAIN.vertexEnd.slice(0, -1)}v_tgcs_fog=vec2(gl_Position.w,ele);}`)
    : undefined
/** The air over `fragColor`, a place on the ground, as the lines of a shader that has fogFragment's own values (airValues). */
export const AIR_OVER = ''
  + 'highp float tgcsP=v_tgcs_fog.y*u_tgcs_fog.z,tgcsE=u_tgcs_fog.w*u_tgcs_fog.z,tgcsUp=tgcsE-tgcsP;'
  + 'highp float tgcsMean=abs(tgcsUp)>0.001?(exp(-tgcsP)-exp(-tgcsE))/tgcsUp:exp(-tgcsP);'
  + 'highp float tgcsAir=v_tgcs_fog.x*u_tgcs_fog.x*u_tgcs_fog.y*tgcsMean*u_tgcs_fog_color.a;'
  + `vec3 tgcsKeep=exp(-tgcsAir*${DIMS});`
  + 'fragColor.rgb=fragColor.rgb*tgcsKeep+u_tgcs_fog_color.rgb*fragColor.a*(1.0-tgcsKeep);'
  // Toward where the map stops drawing it, the ground goes all into the air's color: its edge is not seen against the sky.
  // Only what is looked at near level, which is where that edge is: from above the map's far end is just past the ground
  // itself, and all of it would go (the sine of the look below level, from 10 to 20 degrees)
  + 'highp float tgcsDown=(u_tgcs_fog.w-v_tgcs_fog.y)/max(v_tgcs_fog.x*u_tgcs_fog.x,1.0);'
  + 'fragColor.rgb=mix(fragColor.rgb,u_tgcs_fog_color.rgb*fragColor.a,smoothstep(u_tgcs_edge.x,u_tgcs_edge.y,v_tgcs_fog.x)*(1.0-smoothstep(0.17,0.34,tgcsDown))*u_tgcs_fog_color.a);'
/**
 * The ground's fragment shader with the air. u_tgcs_fog: meters in a unit, 1 / reach, 1 / height, the eye's height (Air); its
 * color's alpha 0 is none. The air's thickness falls as e^(-h / height), so its mean from the eye to a point is
 * (e^(-hp) - e^(-he)) / (he - hp) in heights, and e^(-h) where the two are level.
 */
export const fogFragment = (source: string): string | undefined =>
  source.includes(TERRAIN.fragmentIn) && source.includes(TERRAIN.fragmentEnd)
    ? source.replace(TERRAIN.fragmentIn, `in highp vec2 v_tgcs_fog;uniform highp vec4 u_tgcs_fog;uniform vec4 u_tgcs_fog_color;uniform highp vec2 u_tgcs_edge;${TERRAIN.fragmentIn}`)
      .replace(TERRAIN.fragmentEnd, `${TERRAIN.fragmentEnd.slice(0, -1)}`
        + `${AIR_OVER}}`)
    : undefined
/**
 * The sky's fragment shader with the air's color under the line it ends at, u_tgcs_under of it. The ground is drawn over it,
 * and where there is none the far ground's own color is seen, into which the sky goes at that line too: past the far end of
 * the world's map, which is at 85 degrees north and south and from far out nearer than the map draws; where the far ground is
 * lower than MapLibre takes it to be, from high up; and where its pictures have not come. By the maintainer: the map's edge
 * goes softly into the sky, always. Before, a dark bar stood between them.
 */
export const skyUnder = (source: string): string | undefined =>
  source.includes(SKY.fragmentIn) && source.includes(SKY.fragmentOver)
    ? source.replace(SKY.fragmentIn, `uniform float u_tgcs_under;${SKY.fragmentIn}`).replace(SKY.fragmentOver, `${SKY.fragmentOver} else {fragColor=u_horizon_color*u_tgcs_under;}`)
    : undefined

/** What a shader with the air in it is given: u_tgcs_fog, u_tgcs_fog_color and u_tgcs_edge. */
export function airValues(air: Air | undefined): { fog: [number, number, number, number]; color: [number, number, number, number]; edge: [number, number] } {
  const far = air && Number.isFinite(air.far) && air.far > 0 ? air.far : 1e30
  return { fog: [air?.metersPerUnit ?? 0, air?.invReach ?? 0, air?.invHeight ?? 0, air?.eye ?? 0], color: [...(air?.color ?? [0, 0, 0] as const), air?.amount ?? 0], edge: [far * EDGE_FROM, far * EDGE_TO] }
}

const hooked = new WeakSet<WebGL2RenderingContext>()
/**
 * Has the ground's shaders, and the sky's, given the air as they are made, before the map draws for the first time; `airNow`
 * says what it is as they are drawn, read once a frame. Undefined: none.
 */
export function hookFog(map: GlMap, airNow: () => Air | undefined): void {
  const gl = map.getCanvas().getContext('webgl2') as WebGL2RenderingContext | null
  if (!gl || hooked.has(gl)) return
  hooked.add(gl)
  const ours = new WeakSet<WebGLShader>(), skies = new WeakSet<WebGLShader>(), attached = new WeakMap<WebGLProgram, WebGLShader[]>()
  const places = new WeakMap<WebGLProgram, { fog: WebGLUniformLocation | null; color: WebGLUniformLocation | null; edge: WebGLUniformLocation | null }>()
  const unders = new WeakMap<WebGLProgram, WebGLUniformLocation | null>()
  const shaderSource = gl.shaderSource.bind(gl), attachShader = gl.attachShader.bind(gl), linkProgram = gl.linkProgram.bind(gl), glUseProgram = gl.useProgram.bind(gl)
  let air: Air | undefined, read = -Infinity
  // once a frame: the ground is drawn piece by piece
  const look = (): Air | undefined => {
    const now = performance.now()
    if (now - read > 4) {
      read = now
      air = airNow()
    }
    return air
  }
  gl.shaderSource = (shader, source) => {
    const fragment = fogFragment(source), sky = fragment === undefined ? skyUnder(source) : undefined
    if (fragment !== undefined) ours.add(shader)
    if (sky !== undefined) skies.add(shader)
    shaderSource(shader, fragment ?? sky ?? fogVertex(source) ?? source)
  }
  gl.attachShader = (program, shader) => {
    attached.set(program, [...(attached.get(program) ?? []), shader])
    attachShader(program, shader)
  }
  gl.linkProgram = (program) => {
    linkProgram(program)
    const shaders = attached.get(program) ?? []
    if (shaders.some((s) => ours.has(s))) places.set(program, { fog: gl.getUniformLocation(program, 'u_tgcs_fog'), color: gl.getUniformLocation(program, 'u_tgcs_fog_color'), edge: gl.getUniformLocation(program, 'u_tgcs_edge') })
    if (shaders.some((s) => skies.has(s))) unders.set(program, gl.getUniformLocation(program, 'u_tgcs_under'))
  }
  gl.useProgram = (program) => {
    glUseProgram(program)
    const under = program && unders.get(program)
    if (under) gl.uniform1f(under, look()?.under ?? 0)
    const at = program && places.get(program)
    if (!at) return
    const { fog, color, edge } = airValues(look())
    gl.uniform4f(at.fog, ...fog)
    gl.uniform4f(at.color, ...color)
    gl.uniform2f(at.edge, ...edge)
  }
}
