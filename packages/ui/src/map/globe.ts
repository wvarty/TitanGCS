/**
 * The Earth's shape on the maps that tilt: Map shape in Map Settings. As a globe it is round from far out, and MapLibre flattens it
 * on the way in, from its zoom 11 to 12, where nothing is seen of the difference.
 */
import type { CustomRenderMethodInput } from 'maplibre-gl'
import { Matrix4, Vector2, Vector3, Vector4 } from 'three'
import { Earth, horizonFrom } from '@tgcs/core/map3d/earth.ts'
import { multiply } from '@tgcs/core/map3d/matrix.ts'
import { EARTH_RADIUS } from '@tgcs/core/mission/geodesy.ts'
import { readSetting, useSetting } from '../stores/settings.ts'
import { isLimited, useLimited } from './quality.ts'

export const MAP_SHAPE = 'Map_Shape', FLAT = 'Flat', GLOBE = 'Globe', SHAPE_DEFAULT = GLOBE
export const isGlobe = (): boolean => !isLimited() && readSetting<string>(MAP_SHAPE, SHAPE_DEFAULT) === GLOBE
export const useGlobe = (): boolean => {
  const [shape] = useSetting<string>(MAP_SHAPE, SHAPE_DEFAULT), limited = useLimited()
  return shape === GLOBE && !limited
}
/** the furthest out a globe goes, as the map's bar has it: all of it is seen there */
export const GLOBE_LEAST = 3
/**
 * From further out than this a map is seen from above only, with north up: a globe and a flat one. There is
 * no 3D to choose there, nor 2D on a globe, which is neither (view-mode.ts useViews). By the maintainer.
 */
export const FLAT_UNDER = 7
/** Whether a zoom, as the map's bar has it, is further out. By what the bar reads: a globe's own goes a little up and down as it is moved. */
export const isFarOut = (zoom: number): boolean => Math.round(zoom) < FLAT_UNDER

/** How far from the middle of a globe, at `c`, a sheet over it goes to be all that is seen from `eye`, in the map's own measure; 0 on a flat map. */
export function horizonOf(earth: Earth, eye: { x: number; y: number; alt: number }, c: { x: number; y: number }): number {
  if (!earth.round) return 0
  const [across, along] = horizonFrom(eye.y, eye.alt / EARTH_RADIUS), x = Math.abs(eye.x - c.x)
  return Math.max(Math.min(0.5, Math.min(x, 1 - x) + across), Math.abs(eye.y - c.y) + along)
}

/** The Earth as a frame of the map is drawn with it. While MapLibre draws a globe its matrix is that one's, and the flat map's is its other. */
export function earthOf({ defaultProjectionData: d }: Pick<CustomRenderMethodInput, 'defaultProjectionData'>): Earth {
  const main = Array.from(d.mainMatrix)
  return d.projectionTransition > 0 ? new Earth(Array.from(d.fallbackMatrix), { round: main, turned: d.projectionTransition, facing: d.clippingPlane }) : new Earth(main)
}
/** What a shader lays over the Earth by (weather-shaders.ts overEarth). */
export const earthUniforms = () => ({
  place: { value: new Matrix4() }, sphere: { value: new Matrix4() }, facing: { value: new Vector4() }, spot: { value: new Vector3() }, tall: { value: new Vector2(1, 0) }, turned: { value: 0 },
})
/** Lays a sheet round a place: `unit` of the map's own measure is 1 in it. */
export function layOver(u: ReturnType<typeof earthUniforms>, earth: Earth, x: number, y: number, z: number, unit: number): void {
  u.place.value.fromArray(multiply(earth.flat, [unit, 0, 0, 0, 0, unit, 0, 0, 0, 0, unit, 0, x, y, z, 1]))
  u.turned.value = earth.turned
  if (!earth.round) return
  // heights in the Earth's radii
  const each = 2 * Math.PI / Math.cosh(Math.PI * (1 - 2 * y))
  u.sphere.value.fromArray(earth.round)
  u.facing.value.fromArray(earth.facing)
  u.spot.value.set(x, y, unit)
  u.tall.value.set(1 + z * each, unit * each)
}
