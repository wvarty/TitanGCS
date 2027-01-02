import './Shell.css'
import './password.tsx'
import { Activity, Suspense, useEffect, useLayoutEffect, useRef, useState, type ComponentType } from 'react'
import { lazy, preload } from '../components/lazy.ts'
import { ProgressDialog } from '../components/Dialog.tsx'
import { cx } from '../components/cx.ts'
import { EmptyState } from '../components/EmptyState.tsx'
import { ConnectionPanel } from '../connection/ConnectionPanel.tsx'
import { useConnects } from '../stores/connect.ts'
import { ErrorBoundary, HostBoundary, PartBoundary } from './ErrorBoundary.tsx'
import { useConnectKeys } from '../connection/keys.ts'
import { navigate, screens, useNavigation, type Screen } from './navigation.ts'
import PluginScreen from '../plugins/Screen.tsx'
import { Rail } from './Rail.tsx'
import { Shown, useShortcut, windows } from './shortcuts.ts'
import { useMapKeys } from '../windows/maps/open.ts'
import { useParamKeys } from '../params/keys.ts'
import { useToolKeys } from '../tools/open.ts'
import { useOutputKeys } from '../windows/outputs/open.ts'
import { TopBar } from './TopBar.tsx'
import { useField, useVehicles } from '../stores/vehicles.ts'
import { turn, turns, useArrive, usePanel, useStay } from '../theme/motion.ts'
import { useConnectionRules, useNavRules, usePageTransitions } from '../theme/panels.ts'
import { views } from './views.tsx'
import { useMobile } from '../stores/form.ts'
import { TouchShell } from './touch/TouchShell.tsx'
import { useTouchState } from './touch/state.ts'
import { ScreenOf, setScreenInSight } from './shown.ts'

const pages: Record<Screen, ComponentType> = {
  fly: lazy(() => import('../fly/index.tsx')),
  plan: lazy(() => import('../plan/index.tsx')),
  setup: lazy(() => import('../setup/index.tsx')),
  sitl: lazy(() => import('../sitl/index.tsx')),
  plugin: PluginScreen,
  settings: lazy(() => import('../settings/index.tsx')),
}
/**
 * Screens that are never put to sleep, by the maintainer: the maps of FLY and PLAN, FLY's video and what their panes hold go on
 * as they are while another screen is open, so that nothing starts over when one is back. Such a screen is out of sight
 * meanwhile (`.screen.away`), and takes no key or press.
 */
const kept: readonly Screen[] = ['fly', 'plan']

export function Shell() {
  const now = useNavigation((s) => s.screen)
  const [seen, setSeen] = useState<readonly Screen[]>([now])
  if (!seen.includes(now)) setSeen([...seen, now])
  const touch = useMobile(), under = useTouchState((s) => s.page !== undefined)
  // the screen in sight, by Page transitions. Swipe, beside the list of screens: it gives way to the one chosen, both
  // moving (motion.ts turn). Blink: the one chosen is there at once, and fades in. Off: it is there
  // all but Off and Blink go with a picture of the screen that leaves (motion.ts turn)
  const how = usePageTransitions(), turned = how !== 'off' && how !== 'blink' && !touch
  const [last, setLast] = useState(now), shown = turned ? last : now
  useLayoutEffect(() => {
    if (last === now) return
    if (turned) turn(screens.indexOf(now) > screens.indexOf(last) ? 'down' : 'up', how, () => setLast(useNavigation.getState().screen))
    else setLast(now)
  }, [turned, how, last, now])
  const arrive = useArrive(shown, screens.indexOf(shown), 'y', 0)
  // what draws by itself rests while its screen is out of sight, but for FLY's (shown.ts); none is in sight while a touch screen's page lies over them
  const sight = touch && under ? 'none' : shown
  useLayoutEffect(() => { setScreenInSight(sight) }, [sight])
  useLayoutEffect(() => () => { setScreenInSight('all') }, [])
  useEffect(() => { preload(Object.values(pages)) }, [])
  const [panel, setPanel] = useState(false)
  const connecting = useConnects((s) => s.list.find((c) => !c.quiet && !c.canceling))
  const connected = useVehicles((s) => Object.keys(s.vehicles).length > 0), armed = useField('armed', false), nav = useNavRules()
  useShortcut('F2', 'Open the fly screen', () => navigate('fly'))
  useShortcut('F3', 'Open the plan screen', () => navigate('plan'))
  // TP's F4 is its CONFIG, which is in SETUP here
  useShortcut('F4', 'Open the setup screen', () => navigate('setup'))
  useParamKeys()
  useMapKeys()
  useToolKeys()
  useOutputKeys()
  useConnectKeys()
  const stage = screens.filter((s) => seen.includes(s)).map((s) => {
    const Page = pages[s], here = s === sight
    return (
      // a screen that was left keeps its state; its effects stop until it is opened again, but for those that are kept awake
      <Activity key={s} mode={here || kept.includes(s) ? 'visible' : 'hidden'}>
        <ScreenOf value={s}>
          <Shown value={here}>
            <main className={cx('screen', !here && 'away')} inert={!here} ref={s === shown && how !== 'off' && !(turned && turns()) ? arrive : undefined} aria-label={s.toUpperCase()}><ErrorBoundary name={s.toUpperCase()} retries={s === 'fly'}><Suspense fallback={null}><Page /></Suspense></ErrorBoundary></main>
          </Shown>
        </ScreenOf>
      </Activity>
    )
  })
  const progress = connecting && <ProgressDialog title={`Connecting to ${connecting.label}`} percent={connecting.percent} text={connecting.text} onCancel={() => connecting.cancel()} />
  if (touch) return <><TouchShell>{stage}</TouchShell>{progress}</>
  return (
    <div className={cx('app', windows && 'own-bar')} data-part="app" data-nav={nav.mode} data-reveal={nav.reveal} data-connected={connected || undefined} data-armed={armed || undefined}>
      <PartBoundary name="Left bar"><Rail {...nav} /></PartBoundary>
      <div className="main">
        <PartBoundary name="Top bar"><TopBar panelOpen={panel} onPanel={setPanel} /></PartBoundary>
        <div className="stage-area">
          {stage}
          <HostBoundary id="connection"><Side open={panel} onClose={() => setPanel(false)} /></HostBoundary>
        </div>
      </div>
      {progress}
    </div>
  )
}

/** The Connection panel, at the page's right side: over it or beside it, as the theme has it. */
function Side({ open, onClose }: { open: boolean; onClose(): void }) {
  const box = useRef<HTMLElement & HTMLDivElement>(null), { mode } = useConnectionRules(), lies = mode === 'overlay'
  const [there, gone] = useStay(open)
  usePanel(box, open, gone, mode)
  // it stays over the page while that is used: its own button in the top bar, the layout's there and its Close take it away, by the maintainer
  // what lies over the page is glass, and only the glass itself can fade; what makes room moves with the gap beside it
  return there && <div className="side" ref={lies ? undefined : box} data-lies={lies || undefined}><ConnectionPanel {...(lies && { ref: box })} going={!open} onClose={onClose} /></div>
}

/** A window with one thing in it. */
export function PopOut({ view }: { view: string }) {
  const View = Object.hasOwn(views, view) ? views[view] : undefined
  if (!View) return <div className="app"><EmptyState icon="warn" title="Nothing to show">There is no “{view}”.</EmptyState></div>
  const all = <ErrorBoundary name="This window"><Suspense fallback={null}><View /></Suspense></ErrorBoundary>
  // what is a pane or a window elsewhere gets all of this one, and scrolls when it needs more
  return <div className="app">{/^(window|fly):/.test(view) ? <div className={cx('popped col grow', view.startsWith('window:') ? 'pad' : 'page')}>{all}</div> : all}</div>
}
