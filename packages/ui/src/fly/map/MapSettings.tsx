import './map-settings.css'
import { CUSTOM, DAY, GOLDEN_HOUR, HOUR_DEFAULT, NIGHT, OFF, REALTIME } from '@tgcs/core/map3d/daylight.ts'
import { ELEVATION_SOURCES } from '@tgcs/core/api/services.ts'
import { SHOW_COT } from '../../map/tak.tsx'
import { ELEVATION_DEFAULT, ELEVATION_SOURCE, elevationSource } from '@tgcs/core/api/services-config.ts'
import { TfrStatus } from '../../map/airspace/Airspace.tsx'
import { ADSB_MOST, ADSB_MOST_DEFAULT, ADSB_MODELS } from '../../map/airspace/traffic.ts'
import { showWindow } from '../../windows/WindowHost.tsx'
import { Beside, Button, Card, Checkbox, ColorField, confirm, Dialog, Fold, Info, KeyValue, NumberField, prompt, Select, showError, Slider } from '../../components/index.ts'
import { lineColors } from '../../map/index.ts'
import { LENGTH, LINES } from '../../map/ModelLayer.tsx'
import { ProviderPicker } from '../../map/ProviderPicker.tsx'
import { keysText } from '../../shell/shortcut-list.ts'
import { desktop, readSetting, useSetting, useSettingsFrom, writeSetting } from '../../stores/index.ts'
import { HEIGHTS } from '../../map/wind.ts'
import { WIND_HEIGHT } from '../../map/use-wind.ts'
import { FLAT, GLOBE, MAP_SHAPE, SHAPE_DEFAULT } from '../../map/globe.ts'
import { TRACKPAD } from '../../map/camera.ts'
import { RIGHT_DRAG } from '../../map/right-button.ts'
import { FOG, FOG_DEFAULT, HAZE, HAZE_DEFAULT, useFogKind } from '../../map/fog-setting.ts'
import { CLOUDS, useCloudKind } from '../../map/cloud-setting.ts'
import { HOUR, TIME_OF_DAY } from '../../map/daylight.ts'
import { allKeys as all3D, COLOR, COLOR2, defaults as in3D, hasOwnColors, keys as keys3D, toArgb, useMap3D } from '../../map3d/settings.ts'
import { COORD_SYSTEMS, coordSystem } from '../../map/coords.ts'
import { css } from '../../theme/tokens.ts'
import { FULL, LIMITED, QUALITY, useLimited } from '../../map/quality.ts'
import { can } from '../../stores/browser.ts'
import { useForm, useMobile } from '../../stores/form.ts'
import { MISSION_BAR } from '../MissionProgress.tsx'
import { STATS } from './Nerds.tsx'

/**
 * Each line with the setting that draws it. TP's window has Direction to WP and Target Heading the other way round: there,
 * unticking one hides the other's line (GMapMarkerPlane.cs draws DisplayNavBearing green and DisplayTarget orange).
 */
/** the setting that draws the way the vehicle came: on until turned off */
/** the unit of the wind's dial, by its key in a dashboard's; the planner's while it is empty */
export const WIND_UNIT = 'Map2D_WindUnit'
export const TRACK = 'Map_ShowTrack'
const lines = [
  ['Flight path', TRACK, 'map.track'], ['Current heading', 'GMapMarkerBase_DisplayHeading', lineColors.heading], ['Direction to WP', 'GMapMarkerBase_DisplayTarget', lineColors.target],
  ['Target heading', 'GMapMarkerBase_DisplayNavBearing', lineColors.bearing], ['Ground track', 'GMapMarkerBase_DisplayCOG', lineColors.course],
  ['Turn radius', 'GMapMarkerBase_DisplayRadius', lineColors.radius],
] as const
const tooltipDefault = '{alt}{altunit} {airspeed}{speedunit} id:{sysid} Sats:{satcount} HDOP:{gpshdop} Volts:{battery_voltage}'
/** what Reset puts back: every control of the window */
const keys = [
  ...lines.map(([, key]) => key), LENGTH, 'GMapMarkerBase_InactiveStyle', 'mapicondesc', 'Map2D_ClickWaypointGoThere',
  'Map2D_ShowWind', WIND_UNIT, 'Map2D_ShowPosition', 'Map2D_CoordinateSystem', 'NUM_tracklength', 'MapType', ELEVATION_SOURCE, 'mapCache', MAP_SHAPE,
  'Weather_Wind', WIND_HEIGHT, CLOUDS, TIME_OF_DAY, HOUR, 'Weather_Rain', 'showairports', 'ShowNoFly', SHOW_COT, 'showtfr', 'enableadsb', ADSB_MOST, ADSB_MODELS, 'ClickSwapMAV',
  ...all3D.filter((k) => k !== keys3D.hud), FOG, HAZE, TRACKPAD, RIGHT_DRAG, STATS, QUALITY,
]
/**
 * The one map's settings: TP's Map2DSettingsDialog.cs and what the tilted map takes of its Map3DSettingsDialog.cs.
 * A change shows at once, where TP applies them as the window closes; Reset puts back the defaults.
 * Not TP's Camera Dist and Camera Height, by the maintainer: the chase camera starts behind the vehicle by the model's size, and
 * is moved by dragging and the wheel.
 */
export function MapSettings({ onClose }: { onClose(): void }) {
  const [length, setLength] = useSetting(LENGTH, LINES)
  const [others, setOthers] = useSetting('GMapMarkerBase_InactiveStyle', 'Transparent')
  const [tip, setTip] = useSetting('mapicondesc', '')
  const [system, setSystem] = useSetting('Map2D_CoordinateSystem', 'GEO')
  const [track, setTrack] = useSetting('NUM_tracklength', 200)
  const [elevation, setElevation] = useSetting<string>(ELEVATION_SOURCE, ELEVATION_DEFAULT)
  const [access, setAccess] = useSetting('mapCache', 'ServerAndCache')
  const [shape, setShape] = useSetting<string>(MAP_SHAPE, SHAPE_DEFAULT)
  const [clouds, setClouds] = useCloudKind()
  const [fog, setFog] = useFogKind(), [haze, setHaze] = useSetting(HAZE, HAZE_DEFAULT)
  const [time, setTime] = useSetting(TIME_OF_DAY, OFF as string), [hour, setHour] = useSetting(HOUR, HOUR_DEFAULT)
  const [wind] = useSetting('Weather_Wind', false), [windHeight, setWindHeight] = useSetting(WIND_HEIGHT, 'Auto')
  const [traffic, setTraffic] = useSetting('enableadsb', false)
  const [most, setMost] = useSetting(ADSB_MOST, ADSB_MOST_DEFAULT)
  // Limited has no clouds, no time of day and no models of the aircraft: what was chosen is there again with Full
  const limited = useLimited()
  // the mobile interface's map has no room for the wind's dial, the position and the stats, and is turned by fingers
  const touch = useMobile(), phone = useForm((s) => s.form === 'phone')
  const saved = useSettingsFrom('mapicondesc_default')['mapicondesc_default'] ?? tooltipDefault
  const tooltip = async (on: boolean) => {
    if (!on) return setTip('')
    const text = await prompt({ title: 'Tooltip', label: 'What do you want it to show?', value: saved, action: 'Show' })
    if (!text) return
    setTip(text)
    writeSetting('mapicondesc_default', text)
  }
  const reset = async () => {
    if (!(await confirm({ title: 'Map settings', text: 'Reset all map settings?', action: 'Reset', danger: true }))) return
    for (const k of [...keys, ...(touch ? [MISSION_BAR] : [])]) writeSetting(k, null)
  }
  return (
    <Dialog title="Map settings" width={1030} onClose={onClose} subtitle={phone ? undefined : <Toggle label="Smooth movement" setting={keys3D.smooth} />}
      end={<Button variant="danger-text" onClick={() => void reset()}>Reset</Button>}>
      <div className="mapset">
        <div className="col">
          <Group title="Legend">
            {lines.map(([label, key, color]) => (
              <div key={key} className="fx g8">
                <svg width="30" height="16" aria-hidden><rect width="30" height="16" rx="4" style={{ fill: css('map.vehicle.swatch') }} /><path d="M6 8H24" style={{ stroke: css(color) }} strokeWidth="3" strokeLinecap="round" /></svg>
                <Toggle label={label} setting={key} />
              </div>
            ))}
            <Line label="Line length (px)"><NumberField onCard value={length} onChange={setLength} min={0} max={2000} step={10} width={110} aria-label="Line length (px)" /></Line>
            <Line label="Track length (points)"><NumberField onCard value={track} onChange={setTrack} min={100} max={200000} step={100} width={110} aria-label="Track length (points)" /></Line>
          </Group>
          <Group title="Vehicle">
            <Amount label="Camera FoV" setting={keys3D.fov} first={in3D.fov} min={30} max={120} step={5} decimals={0} unit="°" />
            <Line label="Model file"><ModelFile /></Line>
            <Amount label="Real scale" setting={keys3D.scale} first={in3D.scale} min={0.1} max={10} step={0.1} decimals={2} unit="m" />
            <ModelColors />
            <Checkbox checked={tip !== ''} onChange={(on) => void tooltip(on)}>Show a tooltip on the vehicle</Checkbox>
          </Group>
        </div>
        <div className="col">
          <Group title="Map">
            <Line label="Imagery"><ProviderPicker onCard label="Imagery" width={180} /></Line>
            <Line label="Elevation" info="Ground heights for the map. Fused: SRTM up close, Mapzen farther out and where SRTM has none. SRTM: 30 m detail, large downloads. Mapzen: worldwide, small downloads. Vehicles are always sent SRTM."><Select label="Elevation" onCard value={elevationSource(elevation)} onChange={setElevation} width={150} options={ELEVATION_SOURCES.map((v) => ({ value: v, label: v }))} /></Line>
            <Line label="Map access"><Select label="Map access" onCard value={access} onChange={setAccess} width={150} options={[{ value: 'ServerAndCache', label: 'Server and cache' }, { value: 'ServerOnly', label: 'Server only' }, { value: 'CacheOnly', label: 'Cache only' }]} /></Line>
            <Line label="Map shape" off={limited}><Select label="Map shape" onCard disabled={limited} value={limited ? FLAT : shape} onChange={setShape} width={150} options={[{ value: GLOBE, label: 'Globe' }, { value: FLAT, label: 'Flat' }]} /></Line>
            <div className="fx g6"><Toggle label="Click on waypoint to go there" setting="Map2D_ClickWaypointGoThere" /><Info text="Makes it the current waypoint and switches to Auto, after asking." /></div>
            {!touch && <Toggle label="Wind compass" setting="Map2D_ShowWind" />}
            {/* else in the top bar's menu, by its right button */}
            {touch && <Toggle label="Mission progress" setting={MISSION_BAR} />}
            {!touch && <Toggle label="Position" setting="Map2D_ShowPosition" />}
            <Line label="Coordinates"><Select label="Coordinates" onCard value={coordSystem(system)} onChange={setSystem} width={110} options={COORD_SYSTEMS.map((v) => ({ value: v, label: v }))} /></Line>
            <div className="fx g6 wrap">
              <Button className="grow" onClick={() => void openCache()}>Cache folder</Button>
              <Button className="grow" variant="accent" onClick={() => { onClose(); showWindow('offline-maps') }}>Offline maps</Button>
            </div>
          </Group>
          <Group title="Weather" info="Sends map locations to Open-Meteo and RainViewer (both non-commercial use only) and NASA or EUMETSAT. Clouds are from satellites, up to an hour old, and rain from radars, up to 45 minutes old, or a forecast where there are none. Realtime fog is a forecast. Decorative clouds and haze are made up. Lightning is not measured. Wind is NOAA's forecast: on Auto it is higher the further out the map is.">
            <div className="col">
              <div className="fx g12 wrap">
                <Toggle label="Wind" setting="Weather_Wind" off />
                <Toggle label="Rain" setting="Weather_Rain" off {...(!touch && { tip: `Rain (${keysText('Alt+R')})` })} />
              </div>
              <Under open={wind}><span>Wind height:</span><Select label="Wind height" onCard value={windHeight} onChange={setWindHeight} width={150} options={['Auto', ...HEIGHTS.map((h) => String(h.height))].map((v) => ({ value: v, label: v === 'Auto' ? v : `${v} m` }))} /></Under>
            </div>
            <Line label="Clouds" off={limited} {...(!touch && { tip: `Clouds (${keysText('Alt+C')})` })}><Select label="Clouds" onCard disabled={limited} value={limited ? 'Off' : clouds} onChange={setClouds} width={182} options={[{ value: 'Off', label: 'Off' }, { value: 'Decorative', label: 'Decorative' }, { value: 'Realtime', label: 'Realtime' }]} /></Line>
            <div className="col">
              <Line label="Time of day" off={limited}>
                <Select label="Time of day" onCard disabled={limited} value={limited ? OFF : time} onChange={setTime} width={182} options={[
                  { value: OFF, label: 'Off' }, { value: DAY, label: 'Day' }, { value: GOLDEN_HOUR, label: 'Golden hour' }, { value: NIGHT, label: 'Night' }, { value: REALTIME, label: 'Realtime' }, { value: CUSTOM, label: 'Custom' },
                ]} />
              </Line>
              <Under open={time === CUSTOM && !limited}><span className="mono">{`${String(Math.floor(hour)).padStart(2, '0')}:${hour % 1 ? '30' : '00'}`}</span><span className="grow fx"><Slider label="Hour of the day" value={hour} min={0} max={23.5} step={0.5} onChange={setHour} /></span></Under>
            </div>
            <div className="col">
              <Line label="Fog / haze" off={limited}><Select label="Fog / haze" onCard disabled={limited} value={limited ? FOG_DEFAULT : fog} onChange={setFog} width={182} options={[{ value: 'Decorative', label: 'Decorative' }, { value: 'Realtime', label: 'Realtime' }]} /></Line>
              <Under open={fog !== 'Realtime' && !limited}><span>Amount:</span><NumberField onCard aria-label="Haze amount" value={haze} min={0} max={100} step={10} decimals={0} unit="%" width={110} steppers onChange={setHaze} /></Under>
            </div>
          </Group>
        </div>
        <div className="col">
          <Group title="Overlays">
            <Toggle label="Airports" setting="showairports" off />
            <Toggle label="No-fly zones" setting="ShowNoFly" />
            {can.ports && <Toggle label="Cursor on Target" setting={SHOW_COT} />}
            <div className="col">
              <div className="fx g8" style={{ minHeight: 26 }}>
                <Checkbox checked={traffic} onChange={(on) => void (on ? askTraffic() : Promise.resolve(true)).then((yes) => yes && setTraffic(on))}>ADS-B traffic</Checkbox>
                {/* how many at most, the nearest to the vehicle or to the middle of the map (by the maintainer) */}
                <Beside open={traffic}><NumberField small onCard aria-label="Most aircraft" start="Max" data-tip="Most aircraft shown, the nearest" value={most} min={1} max={2000} step={10} decimals={0} width={100} onChange={setMost} /></Beside>
              </div>
              <Under open={traffic}><Toggle label="Always show 3D models" setting={ADSB_MODELS} off none={limited} /></Under>
            </div>
            <div className="col">
              <Toggle label="TFRs (US temporary flight restrictions)" setting="showtfr" />
              <TfrStatus />
            </div>
            <Button onClick={() => { onClose(); showWindow('propagation') }}>Propagation</Button>
          </Group>
          <Group title="System">
            <Line label="Quality" info="Limited is for slow computers: a flat 2D map, north up, with vehicles and ADS-B aircraft as flat icons. It has wind and rain, but no terrain, clouds or time of day, and at most 30 frames a second. Full has everything."><Select label="Quality" onCard value={limited ? LIMITED : FULL} onChange={(v) => writeSetting(QUALITY, v)} width={150} options={[{ value: LIMITED, label: 'Limited' }, { value: FULL, label: 'Full' }]} /></Line>
            {/* else beside the title, for which a phone has no room */}
            {phone && <Toggle label="Smooth movement" setting={keys3D.smooth} />}
            {!touch && <>
              <div className="fx g6"><Toggle label="Right-click to tilt/rotate" setting={RIGHT_DRAG} off none={limited} /><Info text="Usually done by dragging with the middle button. Useful without one, or without a trackpad." /></div>
              <Toggle label="Trackpad 3D controls" setting={TRACKPAD} none={limited} />
              <Toggle label="Stats for nerds" setting={STATS} off />
            </>}
          </Group>
          <Group title="Swarm">
            <Toggle label="Click on vehicle to select" setting="ClickSwapMAV" off />
            <Line label="Other vehicles"><Select label="Other vehicles" onCard value={others === 'Normal' ? others : 'Transparent'} onChange={setOthers} width={150} options={['Normal', 'Transparent'].map((v) => ({ value: v, label: v }))} /></Line>
          </Group>
        </div>
      </div>
    </Dialog>
  )
}
const openCache = () => desktop.call('shell.openDataFolder', { folder: 'tiles' }).catch((e: unknown) => showError('The map cache folder couldn’t be opened', e))
/** TP AskAdsbServer: the server, and a TCP one's port. False if canceled. */
async function askTraffic(): Promise<boolean> {
  const answer = await prompt({ title: 'ADS-B server', label: 'Server IP or API base URL (see ardupilot.org/planner/docs/common-adsb.html). Live data from adsb.fi is for personal, non-commercial use.', value: readSetting('adsbserverv2', readSetting('adsbserver', '')) || 'https://opendata.adsb.fi', action: 'OK' })
  if (!answer) return false
  const server = answer.trim().replace(/\/$/, '')
  if (!/^http/i.test(server)) {
    const port = await prompt({ title: 'Server port', label: 'Server port?', value: readSetting('adsbport', '30003'), action: 'OK' })
    if (!port) return false
    writeSetting('adsbport', port.trim())
  }
  writeSetting('adsbserverv2', server)
  return true
}
function Amount({ label, setting, first, off = false, ...o }: { label: string; setting: string; first: number; min: number; max: number; step: number; decimals: number; unit: string; off?: boolean }) {
  const [value, set] = useSetting(setting, first)
  return <Line label={label} off={off}><NumberField onCard value={value} onChange={set} {...o} width={110} steppers disabled={off} aria-label={label} /></Line>
}
/**
 * The vehicles' two colors, kept as .NET's Color.ToArgb writes them; the theme's until one is picked, and again when a theme is
 * chosen. A person's own GLB file has its own.
 */
function ModelColors() {
  const { primary, secondary, stlPath } = useMap3D(), off = hasOwnColors(stlPath)
  return ([['Primary color', primary, COLOR], ['Secondary color', secondary, COLOR2]] as const).map(([label, value, key]) => (
    <Line key={key} label={label} off={off}><ColorField onCard aria-label={label} width={110} value={value} disabled={off} onChange={(c) => writeSetting(key, toArgb(c))} /></Line>
  ))
}
/** The person's own file in place of the model of the vehicle's type: an STL in the primary color, a GLB in its own */
function ModelFile() {
  const [path, set] = useSetting(keys3D.stlPath, '')
  const pick = async () => {
    const chosen = await desktop.call('file.choosePath', { title: 'Select model file', filters: [{ name: '3D Models', extensions: ['glb', 'stl'] }], directory: false })
    if (chosen) set(chosen)
  }
  return (
    <>
      <Button tip={path.split(/[\\/]/).pop() || undefined} onClick={() => void pick()}>Choose file</Button>
      <Beside open={path !== ''}><Button aria-label="Reset the model file" onClick={() => set(null)}>Reset</Button></Beside>
    </>
  )
}
/** `none`: it is off for now, and can't be turned on, whatever was chosen */
function Toggle({ label, setting, off = false, none = false, tip }: { label: string; setting: string; off?: boolean; none?: boolean; tip?: string }) {
  const [on, set] = useSetting(setting, !off)
  return <Checkbox checked={on && !none} disabled={none} onChange={set} {...(tip && { tip })}>{label}</Checkbox>
}
const Group = ({ title, info, children }: { title: string; info?: string; children: React.ReactNode }) => <Card title={info ? <span className="fx g6">{title}<Info text={info} /></span> : title}>{children}</Card>
/** `off`: what it is for can't be changed now, and its name is as gray as that */
const Line = ({ label, info, off, tip, children }: { label: string; info?: string; off?: boolean | undefined; tip?: string; children: React.ReactNode }) => (
  <KeyValue name={<span className="fx g6" data-tip={tip} style={off ? { color: 'var(--dis)' } : undefined}>{label}{info && <Info text={info} />}</span>}>{children}</KeyValue>
)
/**
 * What belongs to the setting above it, there while that is so, with a line down from that one's middle that bends to it, as round
 * as the theme's corners. The two are in one `.col`, which has no gap that would stay as this one closes.
 */
const Under = ({ open, children }: { open: boolean; children: React.ReactNode }) => (
  <Fold open={open}><div className="fx g8" style={{ position: 'relative', marginTop: 8, paddingLeft: 24 }}>
    <i className="abs" style={{ left: 7, top: -9, width: 13, height: 'calc(50% + 10px)', boxSizing: 'border-box', border: 'solid var(--t3)', borderWidth: '0 0 1px 1px', borderBottomLeftRadius: 'var(--r4)' }} />
    {children}
  </div></Fold>
)
