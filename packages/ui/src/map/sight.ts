/**
 * Whether a map is on the screen (shell/shown.ts). FLY's and PLAN's maps stay while another screen is open, out of sight. Nothing
 * of PLAN's is drawn or moved each frame meanwhile: as its screen is back it is drawn again, as things are then. FLY's goes on,
 * with a few pictures a second (BEHIND_MS), which have its tiles and its weather come as they would in sight.
 * A picture taken of a map out of sight holds it in sight while it is taken (keepInSight). It rests too while FLY's panels move.
 */
import { useCallback, useSyncExternalStore } from 'react'
import type { Map as GlMap } from 'maplibre-gl'
import { isBehind, onPanelsMoving, onSight, panelsMoving, sightOf, type Sight } from '../shell/shown.ts'
import { cancelFrame, endOfFrame, nextFrame } from './pace.ts'
import { isLimited } from './quality.ts'

/** A map's sight: its screen's, or in sight for as long as something holds it (keepInSight). */
interface Held { readonly sight: Sight; held(): boolean; hold(): () => void }
function heldOver(screen: Sight): Held {
  let holds = 0
  const told = new Set<() => void>()
  const shown = (): boolean => holds > 0 || (screen.shown() && !panelsMoving())
  const tell = (): void => { for (const t of [...told]) t() }
  return {
    sight: {
      screen: screen.screen,
      shown,
      onChange(listener) {
        let was = shown()
        const check = () => {
          const now = shown()
          if (now === was) return
          was = now
          listener(now)
        }
        told.add(check)
        const off = screen.onChange(check), moved = onPanelsMoving(check)
        return () => {
          told.delete(check)
          off()
          moved()
        }
      },
    },
    held: () => holds > 0,
    hold() {
      let held = true
      if (holds++ === 0) tell()
      return () => {
        if (!held) return
        held = false
        if (--holds === 0) tell()
      }
    },
  }
}

const sights = new WeakMap<GlMap, Held>()
/** MapView.tsx says which screen its map is on, as it makes the map and before anything is put on it. */
export function setMapSight(map: GlMap, sight: Sight): void {
  sights.set(map, heldOver(sight))
}
/** The sight of the screen a map is on; of the window alone for a map no screen holds. */
export const mapSight = (map: GlMap): Sight => sights.get(map)?.sight ?? sightOf()
/**
 * Counts the map as in sight until what it returns is called, whatever screen is open: for a picture taken of it, which shows it as
 * it is now (windows/outputs/web-images.ts). What moves on it moves, and is drawn, at once (frameLoop).
 */
export function keepInSight(map: GlMap): () => void {
  return sights.get(map)?.hold() ?? (() => undefined)
}
/** Whether the map is in sight, rendering again when that turns. */
export function useMapShown(map: GlMap): boolean {
  const sight = mapSight(map)
  const subscribe = useCallback((changed: () => void) => sight.onChange(changed), [sight])
  return useSyncExternalStore(subscribe, sight.shown, sight.shown)
}
/**
 * Has nothing draw the map while it is out of sight, MapLibre itself included, which asks for a frame for each line that is
 * changed and each tile that comes. As it is back it is drawn once, with all that changed meanwhile. MapView.tsx has it so as it
 * makes the map; what it returns ends the drawing as it is back. `pace`: the least time from one picture to the next, in ms.
 * With Limited it is drawn at the end of the frame all else is drawn in (pace.ts), and not in one of its own.
 */
export function drawInSight(map: GlMap, pace = slowness(map)): () => void {
  const sight = mapSight(map), whole = () => { if (!ended) map.redraw() }
  const now = isLimited() ? () => { endOfFrame(whole) } : map.triggerRepaint.bind(map)
  // behind another screen, and no picture is being taken of it
  const behind = () => isBehind(sight.screen) && !sights.get(map)?.held()
  let last = -Infinity, timer: ReturnType<typeof setTimeout> | undefined, ended = false
  const draw = () => {
    const least = behind() ? Math.max(pace, BEHIND_MS) : pace
    if (!least) return now()
    if (timer !== undefined) return
    const wait = last + least - performance.now()
    if (wait > 0) {
      timer = setTimeout(() => {
        timer = undefined
        if (sight.shown()) draw()
      }, wait)
      return
    }
    last = performance.now()
    now()
  }
  map.triggerRepaint = () => { if (sight.shown()) draw() }
  const off = sight.onChange((on) => { if (on) draw() })
  // one that went on behind another screen is drawn as it is now, as that one goes
  const front = onSight(() => { if (sight.shown() && !behind()) draw() })
  return () => {
    ended = true
    off()
    front()
    clearTimeout(timer)
  }
}
/** The least time from one picture to the next of a map that goes on behind another screen, which has the computer for itself. */
const BEHIND_MS = 250
/** The pictures of a map that the processor draws, on a computer that has few cores: each takes all of them, and the rest of the app waits. */
const SLOW_MS = 250, FEW_CORES = 4
/** A computer without a graphics card, as a virtual one, has its processor draw the map. */
function drawnSlowly(map: GlMap): boolean {
  if (navigator.hardwareConcurrency > FEW_CORES) return false
  const gl = map.getCanvas().getContext('webgl2'), info = gl?.getExtension('WEBGL_debug_renderer_info')
  return !!gl && !!info && /swiftshader|basic render|llvmpipe/i.test(String(gl.getParameter(info.UNMASKED_RENDERER_WEBGL)))
}
/** The least time there is from one picture of a map to the next on this computer, in ms; 0 for as often as the screen has one. */
export const slowness = (map: GlMap): number => (drawnSlowly(map) ? SLOW_MS : 0)
/** Draws the map again, if it is in sight: one out of sight is drawn as it is back (drawInSight). */
export function repaint(map: GlMap): void {
  if (mapSight(map).shown()) map.triggerRepaint()
}

/** How frames are asked for: the browser's (pace.ts), or a test's. */
export interface Frames {
  request(each: (now: number) => void): number
  cancel(id: number): void
  now(): number
}
const browser: Frames = { request: nextFrame, cancel: cancelFrame, now: () => performance.now() }
/** A loop over the frames: `wake` after what `want` reads has changed, `stop` at its end. */
export interface FrameLoop { wake(): void; stop(): void }

/**
 * Calls `each` once a frame while `sight` is shown and `want` says so, and asks for no frame otherwise. As the screen comes
 * back it is called at once, in the same task as the screen is changed, so that what it draws or moves is current before the
 * screen is first seen; `back` says so then. `want`: while it says no the loop rests too, and `wake` starts it again.
 */
export function frameLoop(sight: Sight, each: (now: number, back: boolean) => void, want: () => boolean = () => true, frames: Frames = browser): FrameLoop {
  let id = 0, stopped = false
  const runs = () => !stopped && sight.shown() && want()
  const tick = (now: number, back: boolean) => {
    id = 0
    if (!runs()) return
    id = frames.request((t) => tick(t, false))
    each(now, back)
  }
  const wake = () => {
    if (!id && runs()) id = frames.request((t) => tick(t, false))
  }
  const off = sight.onChange((shown) => {
    if (!shown) {
      frames.cancel(id)
      id = 0
      return
    }
    if (id || !runs()) return
    // what goes wrong here is the loop's, and not the screen's that was changed
    try { tick(frames.now(), true) } catch (e) { queueMicrotask(() => { throw e }) }
  })
  wake()
  return {
    wake,
    stop: () => {
      stopped = true
      off()
      frames.cancel(id)
      id = 0
    },
  }
}
