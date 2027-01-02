import { useEffect, useRef, useState, type ReactNode } from 'react'
import { BARS, NerdMeter, ZOOMS, type Nerds } from '../../map/nerds.ts'
import { useMap } from '../../map/MapView.tsx'
import { frameLoop, mapSight } from '../../map/sight.ts'
import { pixelRatio } from '../../stores/form.ts'
import { useSetting } from '../../stores/index.ts'
import { FEW_FPS, isLimited, useLimited } from '../../map/quality.ts'
import { token } from '../../theme/tokens.ts'

/** The setting that has them over FLY's map, off until turned on: Map Settings, System. */
export const STATS = 'map3d_stats_for_nerds'
/** how often its numbers are read, in ms: the graph goes along with each frame */
const READ_MS = 250
/** the graph's size in px, and the frame time at its top, in ms */
const WIDE = 320, HIGH = 54, MOST = 50
/** between the panel and the map's edge, in px */
const EDGE = 8

type Tone = 'v' | 'dim' | 'gn' | 'yl' | 'rd' | 'info' | 'cy'
/** A piece of a row, in its color. The panel is in English in every language: it is for those who read such numbers. */
const P = ({ t, of = 'v' }: { t: ReactNode; of?: Tone }) => <span className={of} translate="no">{t}</span>
const Row = ({ is, children }: { is: string; children: ReactNode }) => <div className="nrow"><span className="nname" translate="no">{is}</span><span className="nval">{children}</span></div>
const Section = ({ is }: { is: string }) => <div className="nsec"><span translate="no">{is}</span></div>

/** by the most there may be: 60, or those of Limited */
const byRate = (fps: number, most: number): Tone => (fps >= most * 0.9 ? 'gn' : fps >= most / 2 ? 'yl' : 'rd')
const byCpu = (ms: number): Tone => (ms < 8 ? 'gn' : ms < 16 ? 'yl' : 'rd')
const mb = (bytes: number): string => (bytes / 2 ** 20).toFixed(0)
const signed = (n: number): string => `${n >= 0 ? '+' : ''}${n.toFixed(0)}`
const modes = { '2d': '2D', '3d': '3D', chase: 'Chase', fpv: 'FPV', globe: 'Globe' } as const

/** Frame times, what the ground is made of and how it loads, the view and the computer, over the map's upper right corner. */
export function NerdStats() {
  const [on] = useSetting(STATS, false)
  return on ? <Panel /> : null
}

function Panel() {
  const map = useMap()
  const box = useRef<HTMLDivElement>(null), graph = useRef<HTMLCanvasElement>(null)
  const [s, setS] = useState<Nerds>()
  useEffect(() => {
    const meter = new NerdMeter(map), stop = meter.start(), sight = mapSight(map)
    const read = () => {
      if (!sight.shown()) return
      setS(meter.read())
      void meter.look()
      const el = box.current, over = el?.parentElement
      if (!el || !over) return
      // under the map's controls where they reach as far as it
      const top = over.querySelector<HTMLElement>('.fly-top'), last = top?.querySelector('.fly-view')?.lastElementChild
      const reached = last && last.getBoundingClientRect().right + EDGE > over.getBoundingClientRect().right - parseFloat(getComputedStyle(el).right) - el.offsetWidth
      el.style.top = `${(top && reached ? top.offsetTop + top.offsetHeight : 0) + EDGE}px`
      // and smaller where the map is lower than it
      el.style.scale = String(Math.min(1, Math.max(0.5, (over.clientHeight - el.offsetTop - EDGE) / el.offsetHeight)))
    }
    read()
    const timer = setInterval(read, READ_MS), loop = frameLoop(sight, () => { if (graph.current) draw(graph.current, meter) })
    return () => {
      clearInterval(timer)
      loop.stop()
      stop()
    }
  }, [map])
  // a flat map has no ground, no heights and no haze
  const loading = s ? s.queued + s.inFlight : 0, flat = useLimited(), most = flat ? FEW_FPS : 60
  return (
    <div className="nerds" ref={box} role="group" aria-label="Stats for nerds">
      <b className="ntitle"><P t="STATS FOR NERDS" /></b>
      {s && <>
        <Section is="FRAME" />
        <Row is="FPS"><P t={s.fps.toFixed(1)} of={byRate(s.fps, most)} />{most < 60 && <P t={` / ${most}`} of="dim" />}<P t="  avg " of="dim" /><P t={s.average.toFixed(0)} /><P t="  low " of="dim" /><P t={s.low.toFixed(0)} of={byRate(s.low, most)} /></Row>
        <Row is="Frame"><P t={`${(1000 / Math.max(0.1, s.fps)).toFixed(1)} ms`} /><P t="  cpu " of="dim" /><P t={s.cpu.toFixed(1)} of={byCpu(s.cpu)} />{!flat && <><P t="  terrain " of="dim" /><P t={s.ground.toFixed(1)} of={byCpu(s.ground * 2)} /></>}<P t="  up " of="dim" /><P t={s.upload.toFixed(1)} of={byCpu(s.upload * 2)} /></Row>
      </>}
      <div className="ngraph"><canvas ref={graph} width={WIDE} height={HIGH} aria-hidden />{([[1000 / 60, '60'], [1000 / 30, '30']] as const).map(([ms, t]) => <i key={t} style={{ bottom: (ms / MOST) * HIGH }} translate="no">{t}</i>)}</div>
      <div className="nlegend"><i className="gn" /><P t={most < 60 ? '<33 ms' : '<16.7 ms'} of="dim" /><i className="yl" /><P t={most < 60 ? '<67 ms' : '<33 ms'} of="dim" /><i className="rd" /><P t="slower" of="dim" /><i className="line" /><P t="cpu" of="dim" /><span className="grow" /><P t={`0-${MOST} ms`} of="dim" /></div>
      {s && <>
        <Section is={flat ? 'MAP' : 'TERRAIN'} />
        <Row is="Tiles"><P t={s.drawn} /><P t=" drawn  " of="dim" /><P t={s.onGpu} /><P t=" on GPU  " of="dim" /><P t={s.known} /><P t=" known" of="dim" /></Row>
        <Row is="Zooms"><Zooms of={s.zooms} /></Row>
        <Row is="GPU mem"><Memory used={s.bytes} of={s.budget} /></Row>
        <Row is="Queue">{loading === 0 ? <><P t="idle" of="gn" /><P t={`  ${s.atOnce} at once`} of="dim" /></> : <><P t={s.queued} of="info" /><P t=" queued  " of="dim" /><P t={s.inFlight} of="info" /><P t={` in flight / ${s.atOnce}`} of="dim" /></>}</Row>
        <Row is="Loaded"><P t={s.loaded} /><P t={`  ${s.perSecond}/s`} of={s.perSecond > 0 ? 'info' : 'dim'} /><P t="  fetch " of="dim" /><P t={`${s.fetch.toFixed(0)} ms`} />{!flat && <><P t="  mesh " of="dim" /><P t={`${s.mesh.toFixed(0)} ms`} /></>}</Row>
        <Row is="Health"><P t={s.failed} of={s.failed ? 'rd' : 'gn'} /><P t=" failed  " of="dim" /><P t={s.noData} of={s.noData ? 'yl' : 'gn'} /><P t=" no data  " of="dim" /><P t={s.offline} of={s.offline ? 'yl' : 'gn'} /><P t=" offline" of="dim" /></Row>
        {!flat && <Row is="Elevation">{s.waiting > 0 ? <><P t={s.waiting} of="yl" /><P t={` tiles waiting for ${s.source === 'Mapzen' ? 'Mapzen' : 'SRTM'}`} of="dim" /></> : <P t={`${s.source} ready`} of="gn" />}</Row>}
        {s.failed > 0 && s.error && <Row is="Last error"><P t={s.error} of="rd" /></Row>}
        <Section is="VIEW" />
        <Row is="Camera"><P t={modes[s.mode]} of="cy" /><P t={s.connected ? '  vehicle connected' : '  no vehicle'} of="dim" /></Row>
        <Row is="Look"><P t={`${String(Math.round(s.heading) % 360).padStart(3, '0')}°`} /><P t=" hdg  " of="dim" /><P t={`${signed(s.pitch)}°`} /><P t=" pitch  " of="dim" /><P t={`${s.fov.toFixed(0)}°`} /><P t=" fov" of="dim" /></Row>
        <Row is="Range">{!flat && <><P t={`${(s.range / 1000).toFixed(1)} km`} /><P t="  haze " of="dim" /><P t={`${(s.hazeFrom / 1000).toFixed(0)}-${(s.hazeTo / 1000).toFixed(0)} km`} /><P t="  " /></>}<P t="max z" of="dim" /><P t={s.maxZoom} /></Row>
        <Row is="Grid"><P t={`UTM ${Math.abs(s.zone)}${s.zone < 0 ? 'S' : 'N'}`} /><P t="  origin moved " of="dim" /><P t={`${s.moves}x`} /></Row>
        <Section is="SYSTEM" />
        <Row is="GPU"><P t={s.gpu || '-'} /></Row>
        <Row is="OpenGL"><P t={s.gl || '-'} of="dim" /></Row>
        <Row is="Memory">{s.heap ? <><P t={`${mb(s.heap)} MB`} /><P t={` heap  of ${mb(s.heapMost)} MB`} of="dim" /></> : <P t="-" of="dim" />}</Row>
      </>}
    </div>
  )
}
/** The ground's tiles by zoom, as a small histogram from the coarse to the fine. */
function Zooms({ of }: { of: readonly number[] }) {
  const most = Math.max(1, ...of), first = of.findIndex((n) => n > 0), last = of.findLastIndex((n) => n > 0)
  return <><span className="nzooms" aria-hidden>{of.map((n, z) => <i key={z} className={n ? undefined : 'zero'} style={{ height: n ? 2 + (9 * n) / most : 1, ...(n && { background: `color-mix(in srgb,var(--vi),var(--gn) ${Math.round((z / (ZOOMS - 1)) * 100)}%)` }) }} />)}</span>{first >= 0 && <P t={`z${first}-${last}`} />}</>
}
function Memory({ used, of }: { used: number; of: number }) {
  const part = of > 0 ? Math.min(1, used / of) : 0, tone: Tone = part < 0.6 ? 'gn' : part < 0.85 ? 'yl' : 'rd'
  return <><span className="nbar" aria-hidden><i className={tone} style={{ width: `${part * 100}%` }} /></span><P t={mb(used)} of={tone} /><P t={` / ${mb(of)} MB`} of="dim" /></>
}

/** A bar for each frame, green within 60 a second, or as many as there may be, yellow within half of that and red over it, the processor's time as a line, and lines at 60 and 30. */
function draw(el: HTMLCanvasElement, { frames }: NerdMeter): void {
  const dpr = pixelRatio(), ctx = el.getContext('2d')
  if (!ctx) return
  if (el.width !== Math.round(WIDE * dpr) || el.height !== Math.round(HIGH * dpr)) Object.assign(el, { width: Math.round(WIDE * dpr), height: Math.round(HIGH * dpr) })
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0)
  ctx.clearRect(0, 0, WIDE, HIGH)
  const each = WIDE / BARS, from = BARS - frames.count, y = (ms: number) => HIGH - Math.min(1, ms / MOST) * HIGH
  const good = token('status.good'), slow = token('status.caution'), bad = token('status.warning'), [whole, half] = isLimited() ? [42, 70] : [17.5, 34]
  for (let i = 0; i < frames.count; i++) {
    const ms = frames.interval(i)
    ctx.fillStyle = ms <= whole ? good : ms <= half ? slow : bad
    ctx.fillRect((from + i) * each, y(ms), Math.max(1, each - 0.5), HIGH - y(ms))
  }
  ctx.fillStyle = token('text.tertiary')
  for (const ms of [1000 / 60, 1000 / 30]) ctx.fillRect(0, y(ms), WIDE, 0.5)
  ctx.strokeStyle = token('status.violet')
  ctx.lineWidth = 1.5
  ctx.beginPath()
  for (let i = 0; i < frames.count; i++) ctx.lineTo((from + i + 0.5) * each, y(frames.cpu(i)))
  ctx.stroke()
}
