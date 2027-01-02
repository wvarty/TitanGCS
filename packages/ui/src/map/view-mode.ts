/**
 * How the one map is looked at. It is always the 3D map, with the ground's heights and everything on it at its own: 2D is its
 * camera straight above, 3D the camera at a tilt, and in Chase and FPV it goes with a vehicle. By the maintainer: TP has
 * a 2D map and a 3D map apart. Here, which view a map is in and its camera's state, and the hooks that follow them; camera.ts
 * moves the camera.
 */
import { named } from '../analytics/events.ts'
import { track } from '../analytics/track.ts'
import { useSyncExternalStore } from 'react'
import type { Map as GlMap } from 'maplibre-gl'
import { settle } from './camera.ts'
import { isFarOut, useGlobe } from './globe.ts'
import { useMap, useZoom } from './MapView.tsx'
import { isLimited } from './quality.ts'

/** from above; from the side, free; behind the vehicle; from the vehicle */
export type MapMode = '2d' | '3d' | 'chase' | 'fpv'
/** The views from the vehicle, which it rigs the camera to: Chase and FPV. */
export const rigged = (m: MapMode): boolean => m === 'chase' || m === 'fpv'

interface Camera {
  mode: MapMode
  heard: Set<() => void>
  /** the zoom it had before it went with a vehicle, to which it comes back */
  zoom?: number
  /** something else puts the camera where it is, every frame: a flight from one view into another */
  driven?: boolean
  /** the deepest zoom of the map's own views, which a driven camera goes past */
  deepest?: number
  /** the zoom of the view a driven camera shows: of what it looks at, from how far */
  shows?: number | undefined
  /** the camera is in the vehicle, or as near arriving there as the HUD over it takes to fade in (Director.tsx) */
  inside?: boolean
  /** how high a driven camera is over the ground, in the map's own units (of the world's width), for the ground's detail */
  overGround?: number | undefined
}
const cameras = new WeakMap<GlMap, Camera>()
/** A map's view and its camera's state, made as they are first asked for. */
export const cameraOf = (map: GlMap): Camera => {
  let c = cameras.get(map)
  if (!c) cameras.set(map, (c = { mode: '2d', heard: new Set() }))
  return c
}
export const mapMode = (map: GlMap): MapMode => cameraOf(map).mode
/** In 2D or 3D: the map's own camera, and not one that goes with a vehicle. */
export const free = (map: GlMap): boolean => mapMode(map) === '2d' || mapMode(map) === '3d'

/** The map is in this view now, and those that follow it hear so; the camera is not moved. */
export function note(map: GlMap, mode: MapMode): void {
  const c = cameraOf(map)
  if (c.mode === mode) return
  c.mode = mode
  for (const h of c.heard) h()
}

/**
 * Between the two free views the map tilts here. A change to or from a camera that goes with a vehicle is flown by what drives
 * that one (fly/map/Director.tsx), from the view as it is into the other.
 */
export function setMapMode(map: GlMap, mode: MapMode): void {
  const was = mapMode(map)
  // from above alone, with Limited (quality.ts)
  if (was === mode || (mode !== '2d' && isLimited())) return
  const rig = (m: MapMode) => m === 'chase' || m === 'fpv'
  if (!rig(was) && rig(mode)) cameraOf(map).zoom = map.getZoom()
  note(map, mode)
  // not while the camera is flown: what flies it takes it to the new view from where it is
  if (!rig(was) && !rig(mode) && !cameraOf(map).driven) settle(map)
}
/** The zoom the map had before its camera went with a vehicle. */
export const freeZoom = (map: GlMap): number | undefined => cameraOf(map).zoom

/** That the camera is in the vehicle, or as near arriving there as the HUD takes to fade in: what flies it says so. */
export function setInside(map: GlMap, on: boolean): void {
  const c = cameraOf(map)
  if (!!c.inside === on) return
  c.inside = on
  for (const h of c.heard) h()
}
export function useInside(): boolean {
  const map = useMap()
  return useSyncExternalStore((heard) => {
    const c = cameraOf(map)
    c.heard.add(heard)
    return () => { c.heard.delete(heard) }
  }, () => cameraOf(map).inside === true)
}

/** How the map around this component is looked at, and the way to change it. */
export function useMapMode(): [MapMode, (mode: MapMode) => void] {
  const map = useMap()
  const mode = useSyncExternalStore((heard) => {
    const c = cameraOf(map)
    c.heard.add(heard)
    return () => { c.heard.delete(heard) }
  }, () => mapMode(map))
  return [mode, (m) => {
    if (m !== mapMode(map)) track(named('map', m, 'view_chosen'))
    setMapMode(map, m)
  }]
}
/** Which views there are to choose from now. `vehicle`: one is connected that knows where it is, with which Chase and FPV go. */
export function useViews(vehicle: boolean): Readonly<Record<MapMode, boolean>> {
  const far = isFarOut(useZoom()), globe = useGlobe()
  return { '2d': !(far && globe), '3d': !far, chase: vehicle, fpv: vehicle }
}
