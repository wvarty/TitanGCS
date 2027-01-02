/** The main window's part in the simulated vehicles' cameras: it has a worker draw them, and brings the pictures to the services, which stream them. */
import { create } from 'zustand'
import { HOUR_DEFAULT, OFF } from '@tgcs/core/map3d/daylight.ts'
import type { CameraOptions, SitlCamera } from '@tgcs/core/api/services-camera.ts'
import { showError } from '../../components/dialogs.tsx'
import { cloudKind } from '../../map/cloud-setting.ts'
import { HOUR, timeOfDay } from '../../map/daylight.ts'
import type { ShownSky } from '../../map/shown-sky.ts'
import { WeatherAir } from '../../map/weather-air.ts'
import { services } from '../../stores/clients.ts'
import { onSettings, readSetting } from '../../stores/settings.ts'
import { readField, useVehicles } from '../../stores/vehicles.ts'
import { simulated, useSitl } from '../run.ts'
import type { FromCamera, ToCamera } from './camera.worker.ts'
import { mercator } from './layers.ts'
import type { Time } from './light.ts'
import { SkyOver } from './sky.ts'

/** How the drawing of each goes, by instance. */
export interface Drawn { fps: number; /** tiles still to come */ loading: number; online: boolean }
export const useDrawn = create<Record<number, Drawn | undefined>>(() => ({}))

type Preview = Extract<FromCamera, { t: 'preview' }>
const previews = new Map<number, (p: Preview) => void>()
const feeds = new Map<number, AbortController>()
/** The worker goes when no camera has been on for a while: its map takes much of the graphics memory. */
const IDLE_MS = 10_000
/** A graphics card that is lost again so soon won't draw it. */
const LOST_MS = 10_000
let worker: Worker | undefined
let idle: number | undefined
let lost = -Infinity

const tell = (m: ToCamera) => worker?.postMessage(m)
function start(): Worker {
  const w = new Worker(new URL('./camera.worker.ts', import.meta.url), { type: 'module', name: 'SITL camera' })
  const failed = (instance: number, error: string) => { services.call('sitl.cameraFailed', { instance, error }).catch(console.error) }
  w.onmessage = ({ data: m }: MessageEvent<FromCamera>) => {
    switch (m.t) {
      // one that ended meanwhile takes no more
      case 'picture': services.call('sitl.cameraPicture', { instance: m.instance, picture: m.picture }).catch(() => undefined); break
      case 'preview': previews.get(m.instance)?.(m); break
      case 'state': useDrawn.setState({ [m.instance]: { fps: m.fps, loading: m.loading, online: m.online } }); break
      case 'failed': failed(m.instance, m.error); break
      case 'lost': {
        const again = performance.now() - lost > LOST_MS, open = [...feeds.keys()]
        lost = performance.now()
        w.terminate()
        worker = undefined
        if (!again) return open.forEach((i) => failed(i, 'The graphics card stopped drawing it'))
        for (const f of feeds.values()) f.abort()
        feeds.clear()
        sync()
      }
    }
  }
  w.onerror = (e) => { for (const i of feeds.keys()) failed(i, e.message || 'The camera’s worker failed') }
  return w
}
function open(instance: number): void {
  const abort = new AbortController()
  feeds.set(instance, abort)
  clearTimeout(idle)
  if (!worker) {
    worker = start()
    tell({ t: 'sky', sky, clear })
    tell({ t: 'time', time })
  }
  tell({ t: 'open', instance })
  about(instance)
  tell({ t: 'preview', instance, on: previews.has(instance) })
  const mine = () => feeds.get(instance) === abort
  void services.call('sitl.cameraFeed', { instance }, { signal: abort.signal, onProgress: (feed) => { if (mine()) tell({ t: 'feed', instance, feed }) } })
    .catch(() => undefined).then(() => {
      if (!mine()) return
      feeds.delete(instance)
      airs.delete(instance)
      tell({ t: 'close', instance })
      useDrawn.setState({ [instance]: undefined })
      if (feeds.size) return
      clearTimeout(idle)
      idle = window.setTimeout(() => { worker?.terminate(); worker = undefined }, IDLE_MS)
    })
}
/** Draws every camera that is on. One that is switched off ends its feed by itself. */
function sync(): void {
  for (const i of useSitl.getState().status.instances ?? []) if (i.camera.on && !feeds.has(i.instance)) open(i.instance)
}

/** Its autopilot, once it is connected. */
function vehicleOf(instance: number): string | undefined {
  const sysid = useSitl.getState().status.instances?.find((i) => i.instance === instance)?.sysid, { vehicles } = useVehicles.getState()
  return simulated().flatMap((l) => l.vehicles).find((v) => vehicles[v]?.sysid === sysid && vehicles[v]?.compid === 1)
}
const airs = new Map<number, WeatherAir>()
function placeOf(v: string | undefined): { x: number; y: number } | undefined {
  const lat = readField('lat', v), lng = readField('lng', v)
  return v !== undefined && lat && lng ? mercator(lat, lng) : undefined
}
/** What is new about where a camera is: the motors shake it, and it has the map's Rain and its Fog / haze, of its own place. */
function about(instance: number): void {
  const v = vehicleOf(instance), at = placeOf(v)
  tell({ t: 'armed', instance, armed: v === undefined ? undefined : readField<boolean>('armed', v) })
  if (!airs.has(instance)) airs.set(instance, new WeatherAir())
  const rain = at && readSetting('Weather_Rain', false) ? over.rain(at) : 0
  tell({ t: 'weather', instance, rain, air: airs.get(instance)!.at(at, rain) })
}

/** The clouds over them, while they are Realtime: one sky for all, as they are together. Decorative ones are the cameras' own, and else it is clear. */
const over = new SkyOver(followSky)
let sky: ShownSky | undefined, clear = true
function followSky(): void {
  const kind = cloudKind(), next = kind === 'Realtime' ? over.sky : undefined, none = kind !== 'Decorative'
  if (next === sky && clear === none) return
  sky = next
  clear = none
  tell({ t: 'sky', sky, clear })
}

/** The map's sun (map/daylight.ts). */
let time: Time = { kind: OFF, hour: HOUR_DEFAULT }
function followTime(): void {
  const kind = timeOfDay(), hour = readSetting(HOUR, HOUR_DEFAULT)
  if (kind === time.kind && hour === time.hour) return
  time = { kind, hour }
  tell({ t: 'time', time })
}

/** The main window alone. */
export function followCameras(): void {
  useSitl.subscribe(sync)
  const all = () => {
    const at = [...feeds.keys()].sort((a, b) => a - b).map((i) => placeOf(vehicleOf(i))).find((p) => p !== undefined)
    if (at) over.at(at, cloudKind() === 'Realtime', readSetting('Weather_Rain', false))
    followSky()
    for (const instance of feeds.keys()) about(instance)
  }
  onSettings(() => { followTime(); all() })
  followSky()
  followTime()
  sync()
  setInterval(all, 1000)
}

/** Small pictures of what it draws, while they are looked at. Returns what ends them. */
export function watchPreview(instance: number, show: (p: Preview) => void): () => void {
  previews.set(instance, show)
  tell({ t: 'preview', instance, on: true })
  return () => {
    if (previews.get(instance) !== show) return
    previews.delete(instance)
    tell({ t: 'preview', instance, on: false })
  }
}

/** Changes a camera, or switches it on or off. */
export function setCamera(instance: number, changes: Partial<CameraOptions> & { on?: boolean }): Promise<void> {
  const { on, ...options } = changes
  // shown at once; the services tell it back a moment later
  patch(instance, on === false ? { ...options, on } : options)
  return services.call('sitl.camera', { instance, ...changes }).catch((e: unknown) => void showError(on ? 'The camera didn’t start' : 'The camera wasn’t changed', e))
}
const patch = (instance: number, camera: Partial<SitlCamera>) => {
  useSitl.setState(({ status }) => ({ status: { ...status, ...(status.instances && { instances: status.instances.map((i) => (i.instance === instance ? { ...i, camera: { ...i.camera, ...camera } } : i)) }) } }))
}
