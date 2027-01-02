/** The map's clouds (map/cloud-map.ts) for the cameras, whose own WebGL has them on the card once for all vehicles. */
import { FINE_NOISE, fineNoise, OCTAVES, octaveAt, PUFFS, squareAt, STREAKS, streakAt } from '../../map/cloud-pattern.ts'
import { modelAt } from '../../map/model-cloud.ts'
import type { ShownSky } from '../../map/shown-sky.ts'
import { filter, sharpen, type GL, type Values } from './gl.ts'

/** the first of the texture units they take, after the ground's */
const UNIT = 6
/** how far under them the camera is before they are all there, m: as on the map (map/clouds.ts) */
const RISE = 900

/**
 * How high they are over the camera (below 0: under it), and how much of them and of the ice over them is seen: they thin out
 * towards their own height, where they would be a wall. All in m, above the sea but for `low`.
 */
export function deckAt({ low, base }: Pick<ShownSky, 'low' | 'base'>, alt: number): { over: number; strength: number; veil: number } {
  const over = base - alt
  const near = Math.min(1, Math.max(0, over > 0 ? over / Math.min(RISE, low * 0.6) : -over / Math.max(250, low * 0.7)))
  return { over, strength: near * near * (3 - 2 * near), veil: Math.min(1, Math.max(0, over / RISE)) }
}

export class SkyClouds {
  readonly #gl: GL
  readonly #none: WebGLTexture
  #noise: WebGLTexture | undefined
  #sky: ShownSky | undefined
  /** no clouds at all, where there is no sky of the map's */
  clear = false
  /** the world's, the region's, none, the local one: the shader's places for them */
  #seen: (WebGLTexture | undefined)[] = []
  #forecast: WebGLTexture | undefined
  #model: WebGLTexture | undefined

  constructor(gl: GL) {
    this.#gl = gl
    this.#none = this.#texture(() => { gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA8, 1, 1, 0, gl.RGBA, gl.UNSIGNED_BYTE, new Uint8Array(4)) })
  }
  get sky(): ShownSky | undefined { return this.#sky }

  #texture(fill: () => void, smooth?: Parameters<typeof filter>[2]): WebGLTexture {
    const gl = this.#gl, t = gl.createTexture()
    gl.activeTexture(gl.TEXTURE0)
    gl.bindTexture(gl.TEXTURE_2D, t)
    gl.pixelStorei(gl.UNPACK_ALIGNMENT, 1)
    fill()
    gl.pixelStorei(gl.UNPACK_ALIGNMENT, 4)
    if (smooth?.mipmaps) gl.generateMipmap(gl.TEXTURE_2D)
    filter(gl, gl.TEXTURE_2D, smooth)
    return t
  }
  set(sky: ShownSky | undefined, clear = false): void {
    this.clear = clear
    const gl = this.#gl
    for (const t of [...this.#seen, this.#forecast, this.#model]) if (t) gl.deleteTexture(t)
    this.#seen = []
    this.#forecast = this.#model = undefined
    this.#sky = sky
    if (!sky) return
    this.#noise ??= this.#texture(() => {
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.R16F, FINE_NOISE, FINE_NOISE, 0, gl.RED, gl.FLOAT, fineNoise())
      sharpen(gl, gl.TEXTURE_2D, 4)
    }, { mipmaps: true, repeat: true })
    const { world, region, local } = sky.tiers
    this.#seen = [world, region, undefined, local].map((s) => s && this.#texture(() => { gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA8, s.size, s.size, 0, gl.RGBA, gl.UNSIGNED_BYTE, s.pixels) }, { mipmaps: true }))
    const f = sky.forecast
    const m = sky.model
    if (m) this.#model = this.#texture(() => { gl.texImage2D(gl.TEXTURE_2D, 0, gl.R8, m.width, m.height, 0, gl.RED, gl.UNSIGNED_BYTE, m.cloud) }, { repeat: true })
    if (f) this.#forecast = this.#texture(() => { gl.texImage2D(gl.TEXTURE_2D, 0, gl.R16F, f.size, f.size, 0, gl.RED, gl.FLOAT, f.cloud) })
  }

  /** Lays them round a camera at x and y of Mercator's plane, 1 m of which is `unit` of it, and puts their textures in place. */
  lay(x: number, y: number, unit: number): Values {
    const gl = this.#gl, sky = this.#sky
    if (!sky) return { u_live: 0 }
    const { world, region, local } = sky.tiers, f = sky.forecast, m = sky.model, tiers = [world, region, undefined, local]
    ;[this.#noise, this.#forecast, ...this.#seen, this.#model].forEach((t, i) => {
      gl.activeTexture(gl.TEXTURE0 + UNIT + i)
      gl.bindTexture(gl.TEXTURE_2D, t ?? this.#none)
    })
    const span = f ? f.step * f.size : 1
    return {
      u_live: 1, noiseMap: UNIT, cloudField: UNIT + 1, seen0: UNIT + 2, seen1: UNIT + 3, seen2: UNIT + 4, seen3: UNIT + 5, modelCloud: UNIT + 6, modelAt: m ? modelAt(m, x, y, unit) : [0, 0, 0, 0], modelled: [m ? 1 : 0, 0],
      octaves: OCTAVES.flatMap((_, i) => octaveAt(i, x, y, unit)), puffs: PUFFS.flatMap((p, i) => octaveAt(i, x, y, unit, p)), streaks: STREAKS.flatMap((_, i) => streakAt(i, x, y, unit)),
      places: tiers.flatMap((s) => (s ? squareAt(s, x, y, unit) : [0, 0, 0])), amounts: tiers.map((s) => (s ? 1 : 0)),
      // the grid's points are the middles of the texture's pixels
      fieldAt: f ? squareAt({ left: f.left - f.step / 2, top: f.top - f.step / 2, span }, x, y, unit) : [0, 0, 0],
      worlds: [world && world.span >= 1 ? 1 / world.span : 0, f && span >= 1 ? 1 / span : 0], alone: (f || m) && sky.alone ? 1 : 0,
    }
  }
}
