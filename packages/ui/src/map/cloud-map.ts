import {
  DataTexture, DataUtils, HalfFloatType, LinearFilter, LinearMipmapLinearFilter, RedFormat, RepeatWrapping, RGBAFormat, RGFormat, Vector2, Vector3, Vector4, type IUniform,
} from 'three'
import { FINE_NOISE, fineNoise, OCTAVES, octaveAt, PUFFS, squareAt, STREAKS, streakAt } from './cloud-pattern.ts'
import { modelAt, type ModelCloud } from './model-cloud.ts'
import type { Satellite } from './satellite.ts'
import type { Field } from './weather.ts'

export * from './cloud-pattern.ts'

/** what there is of the clouds, the widest first */
export interface Tiers { world?: Satellite | undefined; region?: Satellite | undefined; local?: Satellite | undefined }
/** the newest pictures, and the forecast for where no satellite sees: all of the world's, and a view's for its rain and until the other is there; `alone`: none of the satellites answered */
export interface Sky { tiers: Tiers; field?: Field | undefined; model?: ModelCloud | undefined; alone: boolean }
/** the pictures as they lie on each other: under the local one the one before it, which it comes in over */
const SLOTS = 4, REGION = 1, BEFORE = 2, LOCAL = 3
/** in how many ms a picture comes in */
const COMING = 900

interface Slot { of: Satellite; map: DataTexture; since: number }
function picture(s: Satellite): DataTexture {
  const map = new DataTexture(s.pixels, s.size, s.size, RGBAFormat)
  map.magFilter = LinearFilter
  map.minFilter = LinearMipmapLinearFilter
  map.generateMipmaps = true
  map.needsUpdate = true
  return map
}
/** TP's cloud texture (Scene/CloudField.cs) */
let density: Uint16Array<ArrayBuffer> | undefined
export function noise(): DataTexture {
  density ??= Uint16Array.from(fineNoise(), (v) => DataUtils.toHalfFloat(v))
  const map = new DataTexture(density, FINE_NOISE, FINE_NOISE, RedFormat, HalfFloatType)
  map.wrapS = map.wrapT = RepeatWrapping
  map.generateMipmaps = true
  map.minFilter = LinearMipmapLinearFilter
  map.magFilter = LinearFilter
  map.anisotropy = 4
  map.needsUpdate = true
  return map
}

export class CloudMap {
  readonly #slots: (Slot | undefined)[] = Array.from({ length: SLOTS }, () => undefined)
  readonly #noise = noise()
  readonly #none = new DataTexture(new Uint8Array(4), 1, 1, RGBAFormat)
  #field: { of: Field; map: DataTexture } | undefined
  #model: { of: ModelCloud; map: DataTexture } | undefined
  #alone = false

  constructor() {
    this.#none.needsUpdate = true
  }
  set({ tiers, field, model, alone }: Sky, now = performance.now()): void {
    this.#alone = alone
    this.#put(0, tiers.world, now)
    this.#put(REGION, tiers.region, now)
    const local = this.#slots[LOCAL]
    if (local && tiers.local && local.of !== tiers.local) {
      this.#slots[BEFORE]?.map.dispose()
      this.#slots[BEFORE] = local
      this.#slots[LOCAL] = undefined
    }
    this.#put(LOCAL, tiers.local, now)
    if (field && this.#field?.of !== field) {
      this.#field?.map.dispose()
      const { size } = field.grid
      // cloud, and rain in mm/h
      const map = new DataTexture(Uint16Array.from(field.rows.flatMap((r) => [r.cloud / 100, (r.rain * 60) / r.minutes]), (v) => DataUtils.toHalfFloat(v)), size, size, RGFormat, HalfFloatType)
      map.magFilter = map.minFilter = LinearFilter
      map.needsUpdate = true
      this.#field = { of: field, map }
    }
    if (model && this.#model?.of !== model) {
      this.#model?.map.dispose()
      const map = new DataTexture(model.cloud, model.width, model.height, RedFormat)
      map.magFilter = map.minFilter = LinearFilter
      map.wrapS = RepeatWrapping
      map.needsUpdate = true
      this.#model = { of: model, map }
    }
  }
  #put(i: number, of: Satellite | undefined, now: number): void {
    const have = this.#slots[i]
    if (!of || have?.of === of) return
    have?.map.dispose()
    // a newer picture of the same place takes over at once: it is much the same
    const same = have && i !== LOCAL && have.of.left === of.left && have.of.top === of.top
    this.#slots[i] = { of, map: picture(of), since: same ? have.since : now }
  }
  /** The satellites' pictures there are. */
  pictures(): Satellite[] { return this.#slots.flatMap((s, i) => (s && i !== BEFORE ? [s.of] : [])) }
  /** Whether a picture is still coming in, and the map is to be drawn again. */
  coming(now = performance.now()): boolean {
    return this.#slots.some((s) => s && now - s.since < COMING)
  }
  dispose(): void {
    for (const s of this.#slots) s?.map.dispose()
    for (const t of [this.#noise, this.#none, this.#field?.map, this.#model?.map]) t?.dispose()
  }
  /** The uniforms of the shader's part of this (weather-shaders.ts, cloudMap). */
  static uniforms() {
    return {
      noiseMap: { value: null as DataTexture | null }, cloudField: { value: null as DataTexture | null }, modelCloud: { value: null as DataTexture | null }, modelAt: { value: new Vector4() }, modelled: { value: new Vector2() },
      seen0: { value: null as DataTexture | null }, seen1: { value: null as DataTexture | null }, seen2: { value: null as DataTexture | null }, seen3: { value: null as DataTexture | null },
      octaves: { value: OCTAVES.map(() => new Vector4()) }, streaks: { value: STREAKS.map(() => new Vector4()) }, puffs: { value: PUFFS.map(() => new Vector4()) }, places: { value: Array.from({ length: SLOTS }, () => new Vector3()) }, amounts: { value: new Vector4() },
      fieldAt: { value: new Vector3() }, worlds: { value: new Vector2() }, alone: { value: 0 },
    } satisfies Record<string, IUniform>
  }
  /** Lays it under a plane whose middle is at x and y of the world, 1 of which is `unit` of it. `poles`: a globe's, which has more than Mercator's map. */
  lay(u: ReturnType<typeof CloudMap.uniforms>, x: number, y: number, unit: number, now = performance.now(), poles = false): void {
    u.noiseMap.value = this.#noise
    u.octaves.value.forEach((v, i) => { v.set(...octaveAt(i, x, y, unit)) })
    u.puffs.value.forEach((v, i) => { v.set(...octaveAt(i, x, y, unit, PUFFS[i])) })
    u.streaks.value.forEach((v, i) => { v.set(...streakAt(i, x, y, unit)) })
    ;[u.seen0, u.seen1, u.seen2, u.seen3].forEach((seen, i) => {
      const slot = this.#slots[i]
      seen.value = slot?.map ?? this.#none
      if (slot) u.places.value[i]!.set(...squareAt(slot.of, x, y, unit))
      const t = slot ? Math.min(1, Math.max(0, (now - slot.since) / COMING)) : 0
      u.amounts.value.setComponent(i, t * t * (3 - 2 * t))
    })
    const f = this.#field
    u.cloudField.value = f?.map ?? this.#none
    // the grid's points are the middles of the texture's pixels
    const span = f ? f.of.grid.step * f.of.grid.size : 1
    if (f) u.fieldAt.value.set(...squareAt({ left: f.of.grid.left - f.of.grid.step / 2, top: f.of.grid.top - f.of.grid.step / 2, span }, x, y, unit))
    u.worlds.value.set(this.#slots[0] && this.#slots[0].of.span >= 1 ? 1 / this.#slots[0].of.span : 0, span >= 1 ? 1 / span : 0)
    const model = this.#model
    u.modelCloud.value = model?.map ?? this.#none
    if (model) u.modelAt.value.set(...modelAt(model.of, x, y, unit))
    u.modelled.value.set(model ? 1 : 0, poles ? 1 : 0)
    u.alone.value = (f || model) && this.#alone ? 1 : 0
  }
}
