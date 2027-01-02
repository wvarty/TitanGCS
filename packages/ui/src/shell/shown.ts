import { createContext, useContext, useSyncExternalStore } from 'react'
import type { Screen } from './navigation.ts'

/**
 * Which main screen is in sight, for what draws by itself (a map, the HUD, a loop) to rest while nobody can see it, and to start
 * again at once when it is back. FLY and PLAN stay mounted while another screen is open (Shell.tsx), and so do their loops.
 * FLY does not rest behind another screen, by the maintainer: its map has its tiles and clouds as it is back, and its camera
 * is with the vehicle. Only its map's pictures are fewer meanwhile (isBehind, map/sight.ts).
 *
 * - a screen: that one is in sight, and no other
 * - `'none'`: no screen is: on a touch screen a page (TOOLS, MORE, the link) lies over them all
 * - `'all'`: nothing has said, as in a window with one view and no screens: every screen counts as in sight
 *
 * Whatever it is, nothing is in sight while the window is hidden or minimized (document.visibilityState).
 */
export type InSight = Screen | 'none' | 'all'

let sight: InSight = 'all'
const listeners = new Set<() => void>()
const changed = (): void => { for (const l of [...listeners]) l() }
const subscribe = (l: () => void): (() => void) => {
  listeners.add(l)
  return () => void listeners.delete(l)
}
const page: Pick<Document, 'visibilityState' | 'addEventListener'> | undefined = typeof document === 'undefined' ? undefined : document
page?.addEventListener('visibilitychange', changed)

/** Shell.tsx says which screen is in sight. */
export function setScreenInSight(next: InSight): void {
  if (next === sight) return
  sight = next
  changed()
}
export const screenInSight = (): InSight => sight
/** The window is not hidden or minimized. */
export const windowShown = (): boolean => page?.visibilityState !== 'hidden'

/** Whether a screen goes on behind another one. */
export const goesOn = (screen?: Screen): boolean => screen === 'fly'
/** Another screen, or a page, lies over `screen`. */
export const isBehind = (screen?: Screen): boolean => screen !== undefined && sight !== 'all' && sight !== screen
/** Whether `screen` is in sight now, or goes on as if it were, as FLY does; with none named, whether the window is. */
export const isScreenShown = (screen?: Screen): boolean => windowShown() && (goesOn(screen) || !isBehind(screen))
/** Calls `listener` each time another screen is in sight, and as the window is hidden and back. Returns what stops it. */
export const onSight = subscribe

/** Calls `listener` each time isScreenShown(screen) turns, with what it is now. Returns what stops it. */
export function onScreenShown(screen: Screen | undefined, listener: (shown: boolean) => void): () => void {
  let was = isScreenShown(screen)
  return subscribe(() => {
    const now = isScreenShown(screen)
    if (now === was) return
    was = now
    listener(now)
  })
}

let moving = false
const movers = new Set<() => void>()
/**
 * FLY's panels are on their way to other places (fly/layout/Canvas.tsx): the map, the HUD and the video in them rest meanwhile, as
 * the pictures they are, and are drawn as they are now once the panels are there.
 */
export function setPanelsMoving(on: boolean): void {
  if (on === moving) return
  moving = on
  for (const l of [...movers]) l()
}
export const panelsMoving = (): boolean => moving
/** Calls `listener` as they start and as they are there. Returns what stops it. */
export const onPanelsMoving = (listener: () => void): (() => void) => {
  movers.add(listener)
  return () => void movers.delete(listener)
}
export const usePanelsMoving = (): boolean => useSyncExternalStore(onPanelsMoving, panelsMoving, panelsMoving)

/**
 * The screen a component is on: Shell.tsx puts each of its screens in one. There is none outside them (the top bar, a window over
 * the screens, a window of its own), and what is there is in sight as long as the window is. A portal keeps the screen it came from.
 */
export const ScreenOf = createContext<Screen | undefined>(undefined)
export const useScreenOf = (): Screen | undefined => useContext(ScreenOf)

/** Whether `screen` is in sight, rendering again when that turns. With none named: the screen this component is on (ScreenOf). */
export function useScreenShown(screen?: Screen): boolean {
  const own = useScreenOf(), which = screen ?? own
  const get = () => isScreenShown(which)
  return useSyncExternalStore(subscribe, get, get)
}

/** The same for code outside React (a map layer, a loop), bound to one screen. */
export interface Sight {
  readonly screen: Screen | undefined
  shown(): boolean
  onChange(listener: (shown: boolean) => void): () => void
}
const sights = new Map<Screen | undefined, Sight>()
/** One for each screen, always the same. */
export function sightOf(screen?: Screen): Sight {
  const had = sights.get(screen)
  if (had) return had
  const s: Sight = { screen, shown: () => isScreenShown(screen), onChange: (l) => onScreenShown(screen, l) }
  sights.set(screen, s)
  return s
}
/** The Sight of the screen this component is on, to hand to what it makes. */
export const useSight = (): Sight => sightOf(useScreenOf())
