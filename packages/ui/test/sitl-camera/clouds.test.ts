/** The map's clouds in the simulated vehicles' cameras: at the map's places, and as high as the map has them. */
import { describe, expect, it } from 'vitest'
import { Vector2, Vector3, Vector4 } from 'three'
import { CloudMap } from '../../src/map/cloud-map.ts'
import type { Satellite } from '../../src/map/satellite.ts'
import type { ShownSky } from '../../src/map/shown-sky.ts'
import { nothing } from '../../src/map/weather.ts'
import { hillsAt } from '../../src/map/clouds.ts'
import { deckSeen, murkAt } from '../../src/map/deck.ts'
import { deckAt, SkyClouds } from '../../src/sitl/camera/clouds.ts'
import type { GL } from '../../src/sitl/camera/gl.ts'

const satellite = (left: number, top: number, span: number): Satellite => ({ frames: [], level: 0, left, top, span, size: 2, pixels: new Uint8Array(16) })
/** A graphics card that takes everything, and counts the textures on it. */
function card() {
  const textures = new Set<object>()
  const gl = new Proxy({}, { get: (_, name) => {
    if (name === 'createTexture') return () => { const t = {}; textures.add(t); return t }
    if (name === 'deleteTexture') return (t: object) => textures.delete(t)
    if (name === 'getExtension') return () => null
    return /^[A-Z]/.test(String(name)) ? 1 : () => undefined
  } }) as unknown as GL
  return { gl, textures }
}

describe('the map’s clouds in the camera', () => {
  const tiers = { world: satellite(0, 0, 1), region: satellite(0.8, 0.5, 0.125), local: satellite(0.9, 0.55, 1 / 64) }
  const field = { grid: { ...nothing.grid, left: 0.9, top: 0.55, step: 0.001, size: 8 }, rows: Array.from({ length: 64 }, () => ({ ...nothing.rows[0]!, cloud: 40 })) }
  const sky = (more: Partial<ShownSky> = {}): ShownSky => ({
    tiers, alone: false, low: 600, base: 700, forecast: { left: 0.9, top: 0.55, step: 0.001, size: 8, cloud: new Float32Array(64).fill(0.4) }, ...more,
  })

  it('has each cloud where the map has it', () => {
    const { gl } = card(), camera = new SkyClouds(gl), map = new CloudMap(), u = CloudMap.uniforms()
    const [x, y, unit] = [0.9071, 0.5573, 1 / 35_000_000], model = { width: 8, height: 5, west: 0, cloud: new Uint8Array(40) }
    camera.set(sky({ model }))
    map.set({ tiers, field, model, alone: false }, 0)
    map.lay(u, x, y, unit, 10_000)
    const drawn = camera.lay(x, y, unit)
    for (const name of ['octaves', 'puffs', 'streaks', 'places', 'amounts', 'fieldAt', 'worlds', 'alone', 'modelAt', 'modelled'] as const) {
      const v = u[name].value as number | Vector2 | Vector3 | Vector4 | (Vector3 | Vector4)[]
      const wanted = typeof v === 'number' ? v : Array.isArray(v) ? v.flatMap((a) => a.toArray()) : v.toArray()
      expect(drawn[name], name).toEqual(wanted)
    }
    map.dispose()
  })
  it('goes back to its own sky without them, and leaves no old picture on the card', () => {
    const { gl, textures } = card(), camera = new SkyClouds(gl)
    camera.set(sky())
    const once = textures.size
    camera.set(sky({ low: 800 }))
    expect(textures.size).toBe(once)
    camera.set(undefined)
    // the noise and the empty one stay
    expect(textures.size).toBe(2)
    expect(camera.lay(0.5, 0.5, 1e-8)).toEqual({ u_live: 0 })
    expect(camera.clear).toBe(false)
    // Off, or Realtime without any
    camera.set(undefined, true)
    expect(camera.clear).toBe(true)
  })
  it('hills stand out of the map’s near by, and from far out they lie over all of it', () => {
    expect([1, 14, 57, 1000].map(hillsAt)).toEqual([1, 1, 0, 0])
    expect(hillsAt(30)).toBeCloseTo(0.5)
  })
  it('sees them from under and from over them, and is in them at their height', () => {
    const height = { base: 700 }
    expect(deckAt(height, 150)).toMatchObject({ over: 550, murk: 0 })
    expect(deckAt(height, 700).murk).toBe(1)
    expect(deckAt(height, 1300)).toMatchObject({ over: -600, murk: 0, veil: 0 })
  })
  it('all of them are there up to where a tilted map goes through them', () => {
    for (const under of [900, 50, 1, -1, -50]) expect(deckSeen(under, -under, 600, 1), String(under)).toBe(1)
    expect([60, 30, 10, 0, -10, -30, -60].map((m) => Math.round(murkAt(m) * 100))).toEqual([0, 0, 100, 100, 100, 0, 0])
    // but from straight above, zoomed in, the ground is seen
    expect([1000, 420, 210, 0].map((seen) => deckSeen(-seen, seen, 600, 0))).toEqual([1, 1, 0.5, 0])
  })
})
