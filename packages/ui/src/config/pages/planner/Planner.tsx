import './planner.css'
import { languageOf, languages } from '@tgcs/i18n'
import { useEffect, useState } from 'react'
import { Button, Card, Checkbox, KeyValue, Segmented, Select, SettingCheck, showError } from '../../../components/index.ts'
import { ALT_AMSL } from '../../../fly/actions/alt-amsl.ts'
import { setAspect, useAspectChoice } from '../../../fly/hud/aspect.ts'
import { MapSettings } from '../../../fly/map/MapSettings.tsx'
import { GcsId, UnitSettings } from './parts.tsx'
import { UpdatesCard } from '../../../help/UpdatesCard.tsx'
import { protect } from '../../../shell/password.tsx'
import { ShortcutGrid } from '../../../shell/ShortcutGrid.tsx'
import { can, inBrowser } from '../../../stores/browser.ts'
import { desktop, useSetting, writeSetting } from '../../../stores/index.ts'
import { loadProfile } from '../../../stores/settings.ts'
import { optOutKey } from '../../../analytics/index.ts'
import { FORM, forms, useFinger, useMobile } from '../../../stores/form.ts'
import { chooseTheme, chosenTheme, modeKey, openThemesFolder, themeKey, useThemes } from '../../../stores/themes.ts'
import { useAutoHide, usePageTransitionChoice } from '../../../theme/panels.ts'
import { showWindow } from '../../../windows/WindowHost.tsx'
import { resetSettings, saveProfile } from './profiles.ts'
import { PluginsCard } from '../../../plugins/Card.tsx'
import { StorageCard } from '../../../storage/StorageCard.tsx'
import { SpeechCard } from './SpeechCard.tsx'


/** TP ConfigPlanner.cs CMB_rate*: its lists, its defaults. */
const common = [-1, 0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10]
export const rates = [
  { key: 'CMB_rateattitude', name: 'Attitude', hz: [...common, 50, 100], first: 4 },
  { key: 'CMB_rateposition', name: 'Position', hz: [...common, 20, 50, 100], first: 2 },
  { key: 'CMB_ratestatus', name: 'Mode and status', hz: [...common, 25, 35, 50], first: 2 },
  { key: 'CMB_raterc', name: 'RC', hz: [...common, 25, 35, 50], first: 2 },
  { key: 'CMB_ratesensors', name: 'Sensors', hz: [...common, 25, 50, 100], first: 2 },
] as const
export const ratePresets = { Fast: [8, 4, 4, 4, 4], Medium: [4, 2, 2, 2, 2], Slow: [2, 1, 1, 0, 1] } as const
const presetNames = ['Fast', 'Medium', 'Slow'] as const
const rateName = (hz: number) => (hz < 0 ? "Vehicle's own" : hz === 0 ? 'Off' : `${hz} Hz`)

function Rates() {
  const now = [useSetting(rates[0].key, 4)[0], useSetting(rates[1].key, 2)[0], useSetting(rates[2].key, 2)[0], useSetting(rates[3].key, 2)[0], useSetting(rates[4].key, 2)[0]]
  const preset = presetNames.find((p) => ratePresets[p].every((hz, i) => hz === now[i]))
  return (
    <Card title="Telemetry rates">
      <Segmented label="Telemetry rates" look="card" value={preset ?? ''} options={presetNames.map((p) => ({ value: p as string, label: p }))}
        onChange={(p) => rates.forEach((r, i) => writeSetting(r.key, ratePresets[p as keyof typeof ratePresets][i]!))} />
      {rates.map((r, i) => (
        <KeyValue key={r.key} name={r.name}><Select label={`${r.name} rate`} onCard width={130} value={now[i]} onChange={(hz) => writeSetting(r.key, hz)}
          options={(r.hz as readonly number[]).map((hz) => ({ value: hz, label: rateName(hz) }))} placeholder={rateName(now[i]!)} /></KeyValue>
      ))}
    </Card>
  )
}

function useProfiles() {
  const [list, setList] = useState<{ names: string[]; current: string }>({ names: [], current: '' })
  const read = () => void desktop.call('profiles.list', {}).then(setList, () => undefined)
  useEffect(read, [])
  return { ...list, read }
}

function Language() {
  const [chosen, choose] = useSetting('language', '')
  return <KeyValue name="Language"><Select label="Language" onCard width={170} value={languageOf(chosen || navigator.language)} onChange={choose} options={languages.map((l) => ({ value: l.code, label: l.name }))} /></KeyValue>
}

function Appearance() {
  const [theme] = useSetting(themeKey, ''), [form, setForm] = useSetting<string>(FORM, 'Auto')
  const [mode, setMode] = useSetting(modeKey, 'system')
  const { list: themes, refused } = useThemes()
  const [moves, setMoves] = usePageTransitionChoice(), [autoHide, setAutoHide] = useAutoHide()
  // the mobile interface goes from screen to screen in one way, has no list of them at its left, and gives the HUD its shape
  const aspect = useAspectChoice(), touch = useMobile()
  return (
    <Card title="Appearance">
      <KeyValue name="Theme"><Button title="Open the themes folder" onClick={openThemesFolder}>Open folder</Button><Select label="Theme" onCard accent width={170} value={chosenTheme(theme)} onChange={chooseTheme} options={themes.map((t) => ({ value: t.id, label: t.problem ? `${t.name} (error)` : t.name }))} /></KeyValue>
      {refused && <span className="s12 yl" role="alert">{refused}</span>}
      <Language />
      <KeyValue name="Interface"><Select label="Interface" onCard width={170} value={form} onChange={setForm} options={forms} /></KeyValue>
      {!touch && <KeyValue name="Page transitions"><Select label="Page transitions" onCard width={170} value={moves} onChange={setMoves}
        options={[{ value: 'theme', label: 'Theme setting' }, { value: 'off', label: 'Off' }, { value: 'blink', label: 'Blink' }, { value: 'swipe', label: 'Swipe' }, { value: 'zoom', label: 'Zoom' }, { value: 'crossfade', label: 'Crossfade' }, { value: 'slide', label: 'Slide' }, { value: 'blur', label: 'Blur' }]} /></KeyValue>}
      <KeyValue name="Light or dark"><Select label="Light or dark" onCard width={170} value={mode} onChange={setMode} options={[{ value: 'dark', label: 'Dark' }, { value: 'light', label: 'Light' }, { value: 'system', label: 'System' }]} /></KeyValue>
      {!touch && <KeyValue name="HUD"><Select label="HUD shape" onCard width={170} value={aspect} onChange={setAspect} options={[{ value: 'auto', label: 'Auto' }, { value: '16:9', label: '16:9' }, { value: '4:3', label: '4:3' }, { value: 'free', label: 'Fill the space' }]} /></KeyValue>}
      {!touch && <Checkbox checked={autoHide} onChange={setAutoHide} tip="A press on the logo shows it. Choosing a theme sets it to the theme's.">Auto hide left panel when connected</Checkbox>}
      {!inBrowser && <SettingCheck setting="show_splash" first>Show splash screen</SettingCheck>}
    </Card>
  )
}

function General() {
  const { names, current, read } = useProfiles()
  const [protectedNow] = useSetting('password_protect', false), [refused, setRefused] = useSetting(optOutKey, false)
  const [map, setMap] = useState(false)
  return (
    <Card title="General">
      <KeyValue name="Profile"><Select label="Profile" onCard width={170} value={current} placeholder="Default" onChange={(name) => void loadProfile(name).catch((e: unknown) => showError('The profile was not loaded', e)).then(read)}
        options={[...(current && !names.includes(current) ? [current] : []), ...names].map((n) => ({ value: n, label: n || 'Default' }))} />
        <Button onClick={() => void saveProfile(names, current).then((saved) => saved && read())}>Save</Button></KeyValue>
      <SettingCheck setting="ask_mode_change">Ask before changing mode</SettingCheck>
      <SettingCheck setting="SHOWAGAIN_FlightSummary" first>Show a flight summary on disarm</SettingCheck>
      <SettingCheck setting={ALT_AMSL} tip="In place of above home">Show altitude above sea level (AMSL)</SettingCheck>
      <Checkbox checked={protectedNow} onChange={(on) => void protect(on)}>Password protect setup and settings</Checkbox>
      <Checkbox checked={!refused} onChange={(on) => setRefused(!on)} tip="Which screens and tools are used, under a random id">Share anonymous usage data</Checkbox>
      {/* the window of FLY's map */}
      <div className="fx g6 wrap"><Button onClick={() => setMap(true)}>Map settings</Button><Button onClick={() => showWindow('all-settings')}>All settings</Button>
        <Button variant="danger-text" onClick={() => void resetSettings(current)}>Reset all settings</Button></div>
      {map && <MapSettings onClose={() => setMap(false)} />}
    </Card>
  )
}

/** TP GCSViews/ConfigurationView/ConfigPlanner.cs. A change is kept, and takes effect, at once. */
export default function Planner() {
  const finger = useFinger()
  return (
    <>
      <h1 className="h1">TitanGCS settings</h1>
      <div className="planner">
        <div className="col">
          <General />
          <Appearance />
          {can.folders && <PluginsCard />}
        </div>
        <div className="col">
          <Rates />
          <Card title="Connection">
            <SettingCheck setting="loadwpsonconnect" first>Load waypoints on connect</SettingCheck>
            <SettingCheck setting="Params_BG">Load active vehicle's params in background</SettingCheck>
            <SettingCheck setting="param_background_others" first>Load other vehicles' params in background</SettingCheck>
            {can.ports && <SettingCheck setting="CHK_resetapmonconnect" tip="Pulses DTR as a serial port opens. Leave off for an ESP32 or ELRS TX, which it would reset">Reboot board on serial connect (DTR)</SettingCheck>}
            <SettingCheck setting="norcreceiver" tip="Doesn't warn that there is none">No RC receiver</SettingCheck>
            <GcsId onCard />
          </Card>
          <Card title="Default display units">
            <UnitSettings onCard />
          </Card>
        </div>
        <div className="col"><SpeechCard /><StorageCard />{!inBrowser && <UpdatesCard />}</div>
      </div>
      {!finger && <><h2 className="h2 shortcuts-title">Keyboard shortcuts</h2><ShortcutGrid /></>}
    </>
  )
}
