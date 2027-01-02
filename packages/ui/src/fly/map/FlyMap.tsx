import type { MapMouseEvent } from 'maplibre-gl'
import { useEffect, useLayoutEffect, useRef, useState, type CSSProperties, type ReactNode } from 'react'
import { PartBoundary } from '../../shell/ErrorBoundary.tsx'
import { onPanelsMoving, panelsMoving } from '../../shell/shown.ts'
import { toggleClouds } from '../../map/cloud-setting.ts'
import { TakLayer } from '../../map/tak.tsx'
import { DowdingLayer, dowdingMenu } from '../dowding/index.tsx'
import { speechConversion } from '@tgcs/core/state/speech.ts'
import { findUnit, fromBase, nextUnit, plannerUnits } from '@tgcs/core/dashboard/units.ts'
import type { VehicleInfo } from '@tgcs/core/api/link.ts'
import type { CurrentState } from '@tgcs/core/state/current-state.ts'
import { unitText } from '@tgcs/core/util/units.ts'
import { Checkbox, Disc, Icon, Menu, Segmented, type MenuEntry } from '../../components/index.ts'
import { useInside, useMapMode, useViews, type MapMode } from '../../map/view-mode.ts'
import { LEAST, ModelLayer } from '../../map/ModelLayer.tsx'
import { baseOf, posesOf } from '../../map/poses.ts'
import { wayCame, type Flown } from '../../map/track-math.ts'
import { trailFade } from '../../map/trail.ts'
import { cameraEye, pixelsPerMeter } from '../../map/eye.ts'
import { isPlaced, northEastOf } from '@tgcs/core/mission/geodesy.ts'
import { DEG } from '@tgcs/core/util/math.ts'
import { chaseRest } from './chase.ts'
import { project3, sceneOf } from '../../map/scene3d.ts'
import { frameLoop, mapSight, useMapShown } from '../../map/sight.ts'
import { Hold } from '../touch/Hold.tsx'
import { Director, HUD_FADE, RECENTER, recenter, useCentered } from './Director.tsx'
import { HudPane } from '../hud/HudPane.tsx'
import { defaults as in3D, keys as keys3D } from '../../map3d/settings.ts'
import { PAD } from './clearance.ts'
import { useMapEdges } from './edges.ts'
import { useScreenButton } from '../../shell/screen-button.ts'
import { keysText } from '../../shell/shortcut-list.ts'
import type { IconName } from '../../theme/Icon.tsx'
import { useShortcut } from '../../shell/shortcuts.ts'
import { AreaSelect, MapView, NorthButton, PropagationLayer, MapMarker, recordTracks, Scale, useMap, useTrack, useZoom, VehicleLayer, ZoomRail, type LngLat, type MapViewProps } from '../../map/index.ts'
import { HEIGHTS, windColor, windIn } from '../../map/wind.ts'
import { useShownWind } from '../../map/use-wind.ts'
import { fastRef, readField, readSetting, selectVehicle, useAllFields, useField, useHasPlace, useSelectedKey, useSelectedVehicle, useSetting, useUnits, useVehicleList, useVehicles, writeSetting } from '../../stores/index.ts'
import { useSteady } from '../../stores/steady.ts'
import { flyToCoords, flyToHere, jumpToTag, pointCameraAtCoords, pointCameraHere, setHomeHere, setOriginHere, takeoff, triggerCamera, type Point } from './commands.tsx'
import { WherePill } from '../../map/WherePill.tsx'
import { MapSettings, TRACK, WIND_UNIT } from './MapSettings.tsx'
import { NerdStats } from './Nerds.tsx'
import { useLimited } from '../../map/quality.ts'
import { sitlHere } from '../../sitl/home.ts'
import { RemoteIdStatus } from '../../windows/outputs/RemoteIdStatus.tsx'
import { MapPictures } from '../../windows/outputs/web-images.ts'
import { Airspace } from '../../map/airspace/Airspace.tsx'
import { AdsbLayer } from '../../map/airspace/AdsbLayer.tsx'
import { Radar } from '../../map/airspace/Radar.tsx'
import { AisLayer } from '../../map/airspace/AisLayer.tsx'
import { clickTaken, takeClick } from '../../map/clicks.ts'
import { Corners } from './Corners.tsx'
import { hideMark, pinMark } from '../../map/PointerMark.tsx'
import { insertPoi, PoiLayer, poiMenu } from '../../map/poi/PoiLayer.tsx'
import { KmlLayer } from '../../plan/kml-overlay.tsx'
import { MissionOnMap } from './MissionOnMap.tsx'
import { OrbitLayer } from '../stacked-orbit/OrbitLayer.tsx'
import { stackedOrbitHere, useStackKind } from '../stacked-orbit/state.ts'
import { gimbalMenu, GimbalPointer, GimbalStage } from '../../video/GimbalOnMap.tsx'
import { PhotoLayer } from '../photos/PhotoLayer.tsx'
import { PluginLayers, PluginMapBars, pluginMenu } from '../../plugins/parts.tsx'
import { usePhotos } from '../photos/photos.ts'
import { useLinger } from '../../theme/motion.ts'
import { css, token } from '../../theme/tokens.ts'

recordTracks()

/** The map of the FLY screen: TP's 2D map (FlightData.cs gMapControl1, DataMapOverlay.cs) and its 3D map (Controls/Map3D) in one. */
export function FlyMap({ touch }: { touch?: { /** the vehicle does not move the map now */ still: boolean; onHold(at: LngLat): void; children: ReactNode } } = {}) {
  const [provider] = useSetting('MapType', '')
  // the map goes with the vehicle, always (Director.tsx): not while a finger holds a place on it
  const following = !touch?.still
  const [menu, setMenu] = useState<{ at: LngLat; x: number; y: number; quick?: true }>()
  // a press on the bare map opens the few things of its menu that are done most, once it is clear that it is not the first of
  // a double press, which flies there
  const pressed = useRef<ReturnType<typeof setTimeout>>(undefined)
  useEffect(() => () => clearTimeout(pressed.current), [])
  // A press that closes a menu, the ring under a finger, the large radar, or the box that asks for an altitude, does only that: it opens no menu where it fell, and
  // is not the first of a double press that flies there; nor is one that selects a vehicle. Known as it comes down, before the menu has heard of it.
  const closing = useRef({ now: false, at: -Infinity })
  useEffect(() => {
    const down = (e: PointerEvent) => {
      if (!(e.target instanceof Element) || !e.target.closest('.map')) return
      clearTimeout(pressed.current)
      const open = document.querySelector('.pop.menu:not(.leaving), .tring-over, .radar.large') !== null
      closing.current = { now: open, at: open ? performance.now() : closing.current.at }
    }
    window.addEventListener('pointerdown', down, true)
    return () => window.removeEventListener('pointerdown', down, true)
  }, [])
  // The place something is asked about, a menu or a box, stays marked until it is answered: the map under it may move on with
  // the vehicle (PointerMark.tsx pinMark)
  const [asked, setAsked] = useState<LngLat>()
  const keep = (at: LngLat) => (what: Promise<unknown>): void => {
    setAsked(at)
    void what.catch(() => undefined).finally(() => setAsked((a) => (a === at ? undefined : a)))
  }
  const [settings, setSettings] = useState(false)
  const overlap = usePhotos((s) => s.overlap)
  const vehicle = useSelectedKey()
  const wind = useSetting('Map2D_ShowWind', true)[0]
  const where = useSetting('Map2D_ShowPosition', true)[0]
  const placed = useHasPlace(), several = useVehicleList().length > 1, stack = useStackKind()
  const copter = useSelectedVehicle()?.firmware === 'ArduCopter2'
  // TP's Dowding plugin adds its two where it is installed, which it is not in TP's own build: here while Dowding is enabled
  const [dowding] = useSetting('Dowding_enabled', false)
  return (
    <>
      <GimbalStage>
      <MapView provider={provider} label="Map" screen="fly" tilt
        onClick={(at, e) => {
          const press = e.originalEvent
          if (closing.current.now || touch?.still) return
          if (press.ctrlKey) return keep(at)(flyToHere(at, { x: press.clientX, y: press.clientY }))
          // not on a marker, and not one that a vehicle or an aircraft took, which is known once every listener has had it
          if (!(press.target instanceof HTMLCanvasElement)) return
          clearTimeout(pressed.current)
          pressed.current = setTimeout(() => { if (!clickTaken(press)) setMenu({ at, x: press.clientX, y: press.clientY, quick: true }) }, DOUBLE_MS)
        }}
        {...(!touch && { onDoubleClick: (at, e) => {
          clearTimeout(pressed.current)
          if (performance.now() - closing.current.at < CLOSED_MS) return
          // a waypoint's own click is the one that counts there
          if (!(e.originalEvent.target as Element).closest('.wpm')) keep(at)(flyToHere(at, { x: e.originalEvent.clientX, y: e.originalEvent.clientY }, true))
        }, onContextMenu: (at, e) => {
          clearTimeout(pressed.current)
          setMenu({ at, x: e.clientX, y: e.clientY })
        } } satisfies Partial<MapViewProps>)}>
        <Held at={menu?.at ?? asked} />
        <AreaSelect />
        <PropagationLayer />
        <MapPictures />
        <Airspace />
        <Track />
        <KmlLayer fly />
        <MissionOnMap />
        <PhotoLayer />
        <GimbalPointer />
        <OrbitLayer />
        <PluginLayers />
        <TakLayer />
        <DowdingLayer />
        <PoiLayer first={{ label: 'Go here', run: (p) => void flyToHere(p) }} />
        <AdsbLayer />
        <AisLayer />
        <VehicleLayer />
        <Vehicles onSelect={() => { closing.current.at = performance.now() }} />
        <Views vehicle={vehicle} following={following} />
        {/* touch has the HUD on the screen already */}
        {!touch && <FpvHud />}
        {touch && <Hold onHold={touch.onHold} />}
        {touch?.children}
        {touch ? <div className="over"><div className="pl-mapbars-touch"><PluginMapBars /></div><div className="tmap-right col g8">
          <button type="button" className="tmap" onClick={() => setSettings(true)}><Icon name="layers" size={22} />Map</button>
          {placed && <Recenter touch />}
          <TouchViews vehicle={placed} />
        </div></div> : <div className="over">
          {/* the map's own controls in a line, its settings after all the others (fly.css) */}
          <div className="fly-top">
            <div className="fly-view" data-coach="views">
              <ViewSwitch vehicle={placed}>{placed ? <Recenter /> : <NorthButton />}</ViewSwitch>
              <Disc icon="gear" label="Map settings" onClick={() => setSettings(true)} />
              <PluginMapBars />
            </div>
          </div>
          <Free over><ZoomRail /></Free>
          <Radar />
          <NerdStats />
          <Corners />
          {/* the wind's dial, and beside it the scale over the position; those at the left without it */}
          <div className="fly-where">
            {wind && <Wind />}
            <div className="col g6">
              <RemoteIdStatus />
              <Free><Scale /></Free>
              {where && <Where />}
            </div>
          </div>
        </div>}
      </MapView>
      </GimbalStage>
      {menu && <Menu anchor={menu} entries={menu.quick ? quickMenu(menu.at, menu, keep(menu.at)) : mapMenu(menu.at, overlap, several, copter, dowding, { from: menu, keep: keep(menu.at), stack })} label="Map" onClose={() => setMenu(undefined)} />}
      {settings && <MapSettings onClose={() => setSettings(false)} />}
    </>
  )
}

/**
 * Back to the vehicle, from above and north up: the map's view at rest. In 3D it stays 3D: back to the vehicle first, then to that zoom, as with Limited (Director.tsx recenter). By the maintainer in place of
 * TP's Follow: the map goes with the vehicle until it is moved away from it. While there is none that knows where it is, the
 * compass that turns the map north up is in its place (NorthButton.tsx); not in the mobile interface, where nothing turns the map.
 */
function Recenter({ touch = false }: { touch?: boolean }) {
  const map = useMap()
  // What it says, by the maintainer. Dark: the map was moved away from the vehicle, at whatever zoom. Its mark in the accent:
  // the map goes with the vehicle. Lit all over: it goes with it at the zoom this button puts it at, the view at rest
  const zoom = useZoom(), centered = useCentered(map)
  const rest = centered && Math.abs(zoom - RECENTER) < 0.1, mark = centered && !rest
  return touch
    ? <button type="button" className="tmap" aria-pressed={rest} onClick={() => recenter(map)}><Icon name="follow" size={22} className={mark ? 'cy' : undefined} />Center</button>
    : <Disc icon="follow" label="Re-center" pressed={rest} className={mark ? 'centered' : undefined} onClick={() => recenter(map)} />
}
/**
 * From above, from the side, behind the vehicle and from it: the one map's views. The last two go with a vehicle, and are
 * there while one is connected that knows where it is (`vehicle`); the first two are not from far out (view-mode.ts useViews). `children`:
 * what is before them. After them the HUD's tick, which comes and goes with the view from the vehicle, and then the tick for
 * the aircraft around, always.
 */
function ViewSwitch({ vehicle, children }: { vehicle: boolean; children?: ReactNode }) {
  const [mode, setMode] = useMapMode(), there = useViews(vehicle)
  const [hud, setHud] = useSetting(keys3D.hud, in3D.hud)
  // TP's ADSB of its settings (enableadsb), at hand on the map by the maintainer. It asks for no server here, as Map Settings
  // does where it is turned on: the one that was set, or the one there is without
  const [traffic, setTraffic] = useSetting('enableadsb', false)
  // from above alone, with Limited
  const limited = useLimited(), look = (to: MapMode) => { if (!limited && there[to] && to !== mode) setMode(to) }
  useShortcut('F1', 'Top-down perspective', () => look('2d'))
  useShortcut('F2', 'Tilted 3D perspective', () => look('3d'))
  useShortcut('F3', 'Chase perspective', () => look('chase'))
  useShortcut('F4', 'FPV perspective', () => look('fpv'))
  useShortcut('Alt+A', 'Toggle ADS-B traffic', () => setTraffic(!traffic))
  useShortcut('Alt+R', 'Toggle rain', () => writeSetting('Weather_Rain', !readSetting('Weather_Rain', false)))
  useShortcut('Alt+C', 'Toggle clouds', toggleClouds)
  return (
    <>
      {children}
      {!limited && <Segmented<'2d' | '3d' | 'chase' | 'fpv'> look="accent" label="View" value={mode} onChange={setMode} options={[
          { value: '2d', label: <ViewIcon of="2d" size={18} />, name: '2D', away: !there['2d'], tip: `Top-down perspective (${keysText('F1')})` },
          { value: '3d', label: <ViewIcon of="3d" size={18} />, name: '3D', away: !there['3d'], tip: `Tilted 3D perspective (${keysText('F2')})` },
          { value: 'chase', label: <ViewIcon of="chase" size={18} />, name: 'Chase', away: !there.chase, tip: `Chase perspective (${keysText('F3')})` },
          { value: 'fpv', label: <ViewIcon of="fpv" size={18} />, name: 'FPV', away: !there.fpv, tip: `FPV perspective (${keysText('F4')})` },
        ]} />}
      {/* the HUD's tick, before the aircraft's: it comes and goes with the view from the vehicle, making and giving up its room (fly.css) */}
      <span className={mode === 'fpv' ? 'fly-comes on' : 'fly-comes'} inert={mode !== 'fpv'} aria-hidden={mode !== 'fpv' || undefined}><Checkbox checked={hud} onChange={setHud}>HUD</Checkbox></span>
      <Checkbox checked={traffic} onChange={setTraffic} tip={`ADS-B traffic (${keysText('Alt+A')})`}>ADS-B</Checkbox>
    </>
  )
}
const ICONS: Record<Exclude<MapMode, 'chase'>, IconName> = { '2d': 'flat', '3d': 'cube', fpv: 'goggles' }
/** A view's picture. Chase has the vehicle's own, as FLY's button has. */
function ViewIcon({ of, size }: { of: MapMode; size: number }) {
  const own = useScreenButton()('fly').icon
  return <Icon name={of === 'chase' ? own : ICONS[of]} size={size} />
}
const VIEWS: [MapMode, string][] = [['2d', '2D'], ['3d', '3D'], ['chase', 'Chase'], ['fpv', 'FPV']]
/** The same views for a finger: one button, which says the view there is. */
function TouchViews({ vehicle }: { vehicle: boolean }) {
  const [mode, setMode] = useMapMode(), limited = useLimited(), there = useViews(vehicle), views = VIEWS.filter(([m]) => there[m])
  const [anchor, setAnchor] = useState<Element>()
  if (limited || !views.length) return null
  return (
    <>
      <button type="button" className="tmap" aria-label="View" onClick={(e) => setAnchor(e.currentTarget)}><ViewIcon of={there[mode] ? mode : '3d'} size={22} />{views.find(([m]) => m === mode)?.[1] ?? 'View'}</button>
      {anchor && <Menu anchor={anchor} label="View" onClose={() => setAnchor(undefined)} entries={views.map(([m, label]) => ({ label, checked: m === mode, onSelect: () => { setMode(m); setAnchor(undefined) } }))} />}
    </>
  )
}
/** TP's HUD Overlay of its 3D map (Map3D.cs:527, map3d_hud_overlay): the HUD's marks over the view from the vehicle, which is where they are of it. */
function FpvHud() {
  const [mode] = useMapMode()
  const [hud] = useSetting(keys3D.hud, in3D.hud)
  // With the view it comes as the camera arrives, its fade ending as the flight does: what flies the camera says when
  // (Director.tsx). Ticked while the camera is there already, it comes at once; and it goes at once, with its tick or the view
  const inside = useInside(), on = mode === 'fpv' && hud && inside
  // it fades in and out, and is there until it is out of sight
  const there = useLinger(on, HUD_FADE)
  // Its top and its foot are clear of the map's own controls at the top and at the bottom, by the maintainer: its marks there
  // were under them. By as much at both ends, the more of the two, so that its middle stays the middle of the view, where
  // the camera looks; and by no more than a quarter of the map. With panels over the map it is of the controls at the top alone:
  // those at the bottom go up over the panels, and it was a band across the middle
  const map = useMap(), covers = useMapEdges((s) => s.covers)
  // how its picture goes along with a panel that moves is by its view (layout/layout.css)
  useLayoutEffect(() => { map.getContainer().parentElement!.dataset['view'] = mode }, [map, mode])
  const [inset, setInset] = useState(0)
  useEffect(() => {
    if (!there) return
    const box = map.getContainer().parentElement
    if (!box) return
    const top = box.querySelector<HTMLElement>('.fly-top'), foot = box.querySelector<HTMLElement>('.fly-where')
    const measure = () => {
      if (panelsMoving()) return
      const covered = Object.values(covers).flat().some((c) => c.x < box.offsetWidth && c.y < box.offsetHeight && c.x + c.w > 0 && c.y + c.h > 0)
      // where they are with nothing over the map: a panel by the top moves those too
      const most = Math.max(top ? PAD + top.offsetHeight : 0, foot && !covered ? box.offsetHeight - foot.offsetTop : 0)
      setInset(Math.round(Math.min(most + CLEAR_OF, box.offsetHeight / 4)))
    }
    const sizes = new ResizeObserver(measure)
    for (const el of [box, top, foot]) if (el) sizes.observe(el)
    const arrived = onPanelsMoving(measure)
    measure()
    return () => { sizes.disconnect(); arrived() }
  }, [map, there, covers])
  return there ? <div className={on ? 'fly-hudover on' : 'fly-hudover'} style={{ transitionDuration: `${HUD_FADE}ms`, top: inset, bottom: inset, '--inset': `${inset}px` } as CSSProperties}><PartBoundary name="HUD and video"><HudPane overlay /></PartBoundary></div> : null
}
/** the room between the map's controls and the HUD over it, in px */
const CLEAR_OF = 8
/** how long the HUD over the map takes to come and to go, in ms */
/**
 * What is of the map's own zoom: not there while the camera goes with a vehicle, whose distance is another. It fades in and
 * out with the view, at once: on the camera's way between the two it shows the zoom of the view as it is, and ends at the one
 * it lands at (camera.ts viewZoom). `over`: it has the whole map to lay itself out in, as its controls do.
 */
function Free({ children, over = false }: { children: ReactNode; over?: boolean }) {
  const [mode] = useMapMode()
  const on = mode === '2d' || mode === '3d'
  const there = useLinger(on, HUD_FADE)
  return there ? <div className={`fly-free${over ? ' over' : ''}${on ? ' on' : ''}`}>{children}</div> : null
}
/** how long the camera takes out of the view from the vehicle, and a little more, in ms */
const LEAVES = 1500
/** The vehicles' models, and what moves the camera with a vehicle. The one looked from has no model: it would be all around the eye. */
function Views({ vehicle, following }: { vehicle: string | undefined; following: boolean }) {
  const [mode] = useMapMode()
  // it is still the one looked from on the camera's way out of it
  const fpv = mode === 'fpv'
  const within = useLinger(fpv, LEAVES)
  return (
    <>
      <ModelLayer hide={within ? vehicle : undefined} />
      <Director vehicle={vehicle} follow={following} />
    </>
  )
}

/**
 * TP's menu as FlightData.cs ArrangeMapMenu leaves it (at b96e9ae08), item for item and in its words: the fly-to items and the
 * POIs, then the camera with the gimbal's video and Home, and Misc at the bottom for what is seldom wanted in flight. TP hides
 * Flight planner there, and Takeoff, a copter's that it had for every vehicle. Two of Misc are ours, and there only where they
 * are of use: Takeoff with a copter, and Stacked orbit here, which TP took out with its Swarm tab, while several vehicles
 * are connected. What plugins add comes after, as in TP: Dowding's two while it is enabled, and those of plugins that were
 * turned on. A fresh install has none, as TP's own build.
 */
/** how long a press waits for a second one, which with the first flies there, and what Go here says of that */
const DOUBLE_MS = 250, DOUBLE = 'Double click'
/** a double press this soon after a press that closed a menu or selected a vehicle has that press for its first */
const CLOSED_MS = 700
/**
 * What a press on the map opens: the three of its menu that are done most. By the maintainer; TP's map has its menu on
 * the right button alone, which has all of it here too.
 */
export const quickMenu = (at: LngLat, from?: Point, keep: (what: Promise<unknown>) => void = (what) => void what): MenuEntry[] => [
  { label: 'Go here', shortcut: DOUBLE, onSelect: () => keep(flyToHere(at, from)) },
  { label: 'Add POI', onSelect: () => keep(insertPoi(at)) },
  { label: 'Point gimbal', onSelect: () => keep(pointCameraHere(at)) },
]
/** Holds the map's mark at a place while something is asked about it; lets it go with none. */
function Held({ at }: { at: LngLat | undefined }) {
  const map = useMap()
  const lat = at?.lat, lng = at?.lng
  useEffect(() => {
    pinMark(map, lat === undefined || lng === undefined ? undefined : { lat, lng })
    return () => pinMark(map, undefined)
  }, [map, lat, lng])
  return null
}
/**
 * `from`: where on the screen the menu was asked for; what it asks next is asked there. `keep`: until that is answered.
 */
export function mapMenu(at: LngLat, overlap: boolean, several: boolean, copter: boolean, dowding: boolean, { from, keep = (what) => void what, stack }: { from?: Point; keep?: (what: Promise<unknown>) => void; stack?: string | undefined } = {}): MenuEntry[] {
  return [
    { label: 'Go here', shortcut: DOUBLE, onSelect: () => keep(flyToHere(at, from)) },
    { label: 'Go to coords', onSelect: () => void flyToCoords() },
    poiMenu(at),
    'divider',
    { label: 'Camera/gimbal', items: [
      { label: 'Point here', onSelect: () => void pointCameraHere(at) },
      { label: 'Point at coords', onSelect: () => void pointCameraAtCoords() },
      { label: 'Trigger now', onSelect: () => void triggerCamera() },
      { label: 'Show photo overlap', checked: overlap, onSelect: () => usePhotos.setState((s) => ({ overlap: !s.overlap })) },
      ...gimbalMenu(),
    ] },
    { label: 'Home', items: [
      { label: 'Set EKF origin here', onSelect: () => void setOriginHere(at) },
      { label: 'Set home here', onSelect: () => void setHomeHere(at) },
    ] },
    'divider',
    { label: 'Misc', items: [
      { label: 'Jump to tag', onSelect: () => void jumpToTag() },
      ...sitlHere(at),
      ...(copter ? [{ label: 'Takeoff', onSelect: () => void takeoff() }] : []),
      ...(several ? [{ label: stack === 'copter' ? 'Stacked loiter here' : 'Stacked orbit here', onSelect: () => stackedOrbitHere(at) }] : []),
    ] },
    ...(dowding ? dowdingMenu(at) : []),
    ...pluginMenu('mapMenu', at),
  ]
}

/**
 * The way the selected vehicle came, at the heights it flew: where it was drawn (map/poses.ts), so that nothing of it moves
 * once it is there, and before this map was in sight a curve through the places it said. It fades out as it comes up to the
 * vehicle (map/trail.ts).
 * Flight Path in Map Settings turns it off.
 */
function Track() {
  const map = useMap()
  const vehicle = useSelectedKey()
  // not made again as it grows while the map is out of sight: as it is back, or a picture is taken of it, as it is then
  const points = useTrack(vehicle, useMapShown(map))
  const [shown] = useSetting(TRACK, true)
  // where the line ends that is made as the way grows: from there on it is drawn with the vehicle, frame by frame
  const end = useRef<Flown>(undefined)
  useEffect(() => {
    if (vehicle === undefined || !shown) return
    const scene = sceneOf(map), base = baseOf(vehicle), way = wayCame(points, posesOf(map).way(vehicle))
    end.current = way.at(-1)
    scene.set('track', { lines: [{ path: way.map((p) => ({ ...p, alt: base + p.alt })), color: token('map.track'), width: 2.5 }] })
    return () => {
      end.current = undefined
      scene.set('track', undefined)
    }
  }, [map, vehicle, points, shown])
  useEffect(() => {
    if (vehicle === undefined || !shown) return
    const poses = posesOf(map), scene = sceneOf(map)
    let was = ''
    const off = poses.use(() => {
      // to the vehicle while it is armed, as the path is of then: disarmed and carried off, no line goes after it
      const p = readField<boolean>('armed', vehicle) === true ? poses.get(vehicle) : undefined, from = end.current
      const now = from ? `${from.time} ${p ? `${p.lat.toFixed(7)} ${p.lng.toFixed(7)} ${p.alt.toFixed(2)}` : ''}` : ''
      if (now === was) return
      was = now
      const way = poses.way(vehicle), base = baseOf(vehicle)
      const path = from && [from, ...way.slice(way.findLastIndex((q) => q.time <= from.time) + 1)].map((q) => ({ lat: q.lat, lng: q.lng, alt: base + q.alt }))
      if (p) path?.push({ lat: p.lat, lng: p.lng, alt: p.alt })
      scene.set('track-head', path ? { lines: [{ path, color: token('map.track'), width: 2.5 }] } : undefined)
    })
    return () => {
      off()
      scene.set('track-head', undefined)
    }
  }, [map, vehicle, shown])
  useEffect(() => {
    if (vehicle === undefined) return
    const poses = posesOf(map), scene = sceneOf(map)
    const near = () => {
      const p = poses.get(vehicle), span = poses.spans.get(vehicle)
      if (!p || !span) return undefined
      const { clientWidth, clientHeight } = map.getContainer(), eye = cameraEye(map), { north, east } = northEastOf(p, eye), yaw = p.yaw * DEG
      const behind = -(north * Math.cos(yaw) + east * Math.sin(yaw)), far = Math.hypot(north, east, eye.alt - p.alt)
      return { at: p, ...trailFade({ behind, far, span, rest: chaseRest(span, clientHeight / Math.max(1, clientWidth)) }) }
    }
    for (const id of ['track', 'track-head']) scene.clear(id, near)
    return () => { for (const id of ['track', 'track-head']) scene.clear(id, undefined) }
  }, [map, vehicle])
  return null
}

/**
 * What goes with the vehicles: the tooltip of the selected one (TP's setting mapicondesc), and a press that selects one
 * (ClickSwapMAV), over which the pointer is a hand and the ground's mark is gone.
 */
function Vehicles({ onSelect }: { onSelect(): void }) {
  const map = useMap()
  const list = useVehicleList()
  const [swap] = useSetting('ClickSwapMAV', false)
  const [template] = useSetting('mapicondesc', '')
  const vehicle = useSelectedVehicle(), select = useRef(onSelect)
  useEffect(() => { select.current = onSelect })
  useEffect(() => {
    if (!swap) return
    const poses = posesOf(map), picture = map.getCanvasContainer(), chosen = () => useVehicles.getState().selected
    /** the one drawn there, at its height: within its picture, and as far for a finger, whose vehicles are drawn smaller */
    const under = (at: { x: number; y: number }) => list.flatMap(({ key }) => {
      const p = poses.get(key), q = p && project3(map, p)
      if (!q) return []
      const wide = key === chosen() ? 0 : (poses.spans.get(key) ?? 0) * pixelsPerMeter(map, p), away = Math.hypot(q.x - at.x, q.y - at.y)
      return away <= Math.max(LEAST, wide) / 2 + 4 ? [{ key, away }] : []
    }).sort((a, b) => a.away - b.away)[0]?.key
    let mouse: { x: number; y: number } | undefined
    // they fly out from under a mouse that rests, and in: with every frame
    const look = () => {
      const key = mouse && under(mouse), other = key !== undefined && key !== chosen()
      picture.toggleAttribute('data-vehicle', other)
      hideMark(map, other)
    }
    const move = (e: MapMouseEvent) => {
      mouse = e.originalEvent.buttons || (e.originalEvent.target as Element).closest('.maplibregl-marker') ? undefined : e.point
      look()
    }
    const out = () => {
      mouse = undefined
      look()
    }
    const click = (e: MapMouseEvent) => {
      const key = under(e.point)
      if (key === undefined) return
      takeClick(e.originalEvent)
      select.current()
      void selectVehicle(key)
    }
    const off = poses.use(look)
    map.on('mousemove', move)
    map.on('mouseout', out)
    map.on('click', click)
    return () => {
      off()
      map.off('mousemove', move)
      map.off('mouseout', out)
      map.off('click', click)
      out()
    }
  }, [map, list, swap])
  if (!vehicle || !template) return null
  return <VehicleTip key={vehicle.key} vehicle={vehicle.key}><TipText vehicle={vehicle} template={template} /></VehicleTip>
}
/** Where the vehicle is drawn, as it moves: the state's own position comes a few times a second. Looked at while the map is in sight. */
function usePlace(vehicle: string): (LngLat & { alt: number }) | undefined {
  const map = useMap()
  const [at, setAt] = useSteady<(LngLat & { alt: number }) | undefined>(() => undefined, (was, now) => was?.lat === now?.lat && was?.lng === now?.lng && was?.alt === now?.alt)
  useEffect(() => {
    const look = () => {
      const f = fastRef(vehicle).current
      setAt(f && isPlaced(f) ? { lat: f.lat, lng: f.lng, alt: Math.round(baseOf(vehicle) + f.alt) } : undefined)
    }
    look()
    const loop = frameLoop(mapSight(map), look)
    return () => loop.stop()
  }, [map, vehicle, setAt])
  return at
}
/** Always beside the selected vehicle, at its height: the person's own text. */
function VehicleTip({ vehicle, children }: { vehicle: string; children: ReactNode }) {
  const at = usePlace(vehicle)
  if (!at) return null
  return (
    <MapMarker at={at} anchor="left" z={4} alt={at.alt}>
      <div className="pill ghost s12 n col" style={{ marginLeft: 40, height: 'auto', padding: '5px 10px', whiteSpace: 'pre', alignItems: 'flex-start', gap: 2, pointerEvents: 'none' }}>{children}</div>
    </MapMarker>
  )
}
/** TP's mapicondesc, filled in. */
function TipText({ vehicle, template }: { vehicle: VehicleInfo; template: string }) {
  const fields = useAllFields(), units = useUnits()
  // the mirror of a CurrentState has its fields and no more
  const state = { ...fields, options: { units }, vehicle: { sysid: vehicle.sysid, compid: vehicle.compid } } as unknown as CurrentState
  return <span>{speechConversion(state, template)}</span>
}

/**
 * The wind: its speed, and a mark on the rim where it blows to, larger the stronger it is. None when it is calm. TP
 * DataMapOverlay.DrawWind. By the maintainer with the sign for wind in it, at its bottom, which says what the dial
 * is of; and while the map shows the forecast's wind it is that one, at the middle of the map, with the height it is at under
 * it, and not the vehicle's own. A press shows the next of the units that a dashboard's wind has.
 * The mark has the color that a wind so fast has on the map.
 */
function Wind() {
  const map = useMap(), units = useUnits(), shown = useShownWind((s) => s.of.get(map))
  const own = { from: useField('wind_dir', 0), speed: useField('wind_vel', 0) }
  const [key, setKey] = useSetting(WIND_UNIT, '')
  const planner = plannerUnits(units), unit = findUnit('speed', key, planner)!
  const [view, setView] = useSteady(() => ({ turned: 0, speed: 0, from: 0 }), (was, now) => was.turned === now.turned && was.speed === now.speed && was.from === now.from)
  useEffect(() => {
    // no more often than what is read of it changes: a map that follows a vehicle moves in every frame
    const look = () => {
      const { lat, lng } = map.getCenter(), at = shown && windIn(shown.wind, lat, lng)
      setView({ turned: Math.round(map.getBearing()), speed: Math.round((at?.speed ?? 0) * 20) / 20, from: Math.round(at?.from ?? 0) })
    }
    look()
    map.on('move', look)
    return () => { map.off('move', look) }
  }, [map, shown, setView])
  const { from, speed } = shown ? view : own, level = shown && HEIGHTS[shown.height]
  const value = fromBase(unit, speed), text = value.toFixed(value < 10 ? 1 : 0), said = `${text} ${unit.symbol}`, size = 6 + 4 * Math.min(1, speed / 10)
  const rim = level ? 36 : 27, high = level && `${Math.round(level.height * units.alt.multiplier)} ${units.alt.name}`
  return (
    <button type="button" className={level ? 'fly-wind-box high' : 'fly-wind-box'} aria-label={`Wind ${said} from ${from.toFixed(0)} degrees`}
      data-tip={!level ? "The vehicle's wind: press for the next unit" : level.sea ? `Forecast wind ${high} above sea level: press for the next unit` : `Forecast wind ${high} above ground: press for the next unit`}
      // a press by the mouse leaves no focus on it, whose ring would show with the next key; Tab still does
      onMouseDown={(e) => e.preventDefault()}
      onClick={() => setKey(nextUnit('speed', key, planner)!.key)}>
      <svg className="fly-wind" viewBox={`${-rim} ${-rim} ${rim * 2} ${rim * 2}`} aria-hidden>
        <circle r={rim - 5} style={{ fill: 'none', stroke: css('map.compassRing') }} strokeDasharray="1 3" />
        {speed >= 0.5 && (
          <g transform={`rotate(${from + 180 - view.turned})`} style={{ fill: windColor(speed) }}>
            <path className="fly-wind-to" d={`M0 ${-5 - rim}L${size * 0.8} ${-5 - rim + size * 1.1}H${-size * 0.8}Z`} />
            <circle cy={rim - 5} r="2.5" opacity=".65" />
          </g>
        )}
        <text textAnchor="middle" y={level ? -9 : -2} style={{ fill: css('map.label') }} fontSize={level ? 16 : 14} fontWeight="600">{text}</text>
        <text textAnchor="middle" y={level ? 0 : 7} style={{ fill: css('map.compassUnit') }} fontSize="9" fontWeight="600">{unit.symbol}</text>
        {level && <text className="fly-wind-height" textAnchor="middle" y="11" style={{ fill: 'var(--cy)' }} fontSize="9" fontWeight="600">{high}</text>}
      </svg>
      <Icon name="wind" size={12} stroke={2.4} className="fly-wind-sign" style={{ color: css('map.label') }} />
    </button>
  )
}

/** The vehicle's position, and its height: above home, which is not said, or above sea level with Alt AMSL, which is. */
function Where() {
  const lat = useField('lat', 0), lng = useField('lng', 0), alt = useField('alt', 0), amsl = useField('altoffsethome', 0) !== 0
  const height = unitText(useUnits(), 'alt', alt, 1)
  return <WherePill at={isPlaced({ lat, lng }) ? { lat, lng } : undefined} height={`${height}${amsl ? ' AMSL' : ''}`} copied={`Alt ${height}`} />
}
