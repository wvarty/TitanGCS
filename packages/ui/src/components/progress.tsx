/** Long work behind a window that shows how far it is, with Cancel. */
import { useEffect, useState, type ReactNode } from 'react'
import { create, type StoreApi, type UseBoundStore } from 'zustand'
import type { Progress } from '@tgcs/core/api/link.ts'
import { ProgressDialog } from './Dialog.tsx'
import { ask, showError } from './dialogs.tsx'

/** What the work is given: the same as the options of `link.call` and `services.call`. */
export interface Work<P extends Progress = Progress> { signal: AbortSignal; onProgress(p: P): void }
export interface ProgressOptions<P extends Progress = Progress> {
  /** ms before the window shows, so that work over by then shows none; at once unless said */
  delay?: number
  /** once this says so the work can't be stopped, and Cancel goes */
  sure?(p: P): boolean
  subtitle?: ReactNode
  /** the text until the work says another */
  text?: string
  /** figures under the bar, from the last progress and the seconds since the work started; drawn again 4 times a second */
  facts?(p: P | undefined, seconds: number): { name: string; value: ReactNode }[]
}
/** ms after Cancel from which the window can be closed though the work has not stopped */
const AGAIN = 700
/** Whether an error is the work having been stopped. */
export const isCancel = (e: unknown): boolean => e instanceof Error && e.name === 'AbortError'

interface Shown<P> { now: P | undefined; canceled: boolean; over: boolean }
interface RunningProps<P extends Progress> { title: string; use: UseBoundStore<StoreApi<Shown<P>>>; o: ProgressOptions<P>; started: number; onCancel(): void; onOver(): void }
function Running<P extends Progress>({ title, use, o, started, onCancel, onOver }: RunningProps<P>) {
  const { now, canceled, over } = use()
  const since = () => (performance.now() - started) / 1000
  const [seconds, setSeconds] = useState(since)
  useEffect(() => {
    if (!o.facts) return
    const timer = setInterval(() => setSeconds(since()), 250)
    return () => clearInterval(timer)
  }, [])
  useEffect(() => { if (over) onOver() }, [over, onOver])
  const sure = now !== undefined && (o.sure?.(now) ?? false)
  return (
    <ProgressDialog title={title} subtitle={o.subtitle} percent={now?.percent ?? -1} text={canceled ? 'Canceling' : now?.text ?? o.text ?? ''}
      {...(o.facts && { facts: o.facts(now, seconds) })} {...(!sure && { onCancel })} />
  )
}

/**
 * Runs the work at once, and shows its progress in a window with Cancel, which aborts its signal and says "Canceling" until it
 * ends. The window closes as the work ends. It gives the work's answer, or throws its error: an AbortError once it was canceled.
 * Work that takes its time to stop is not waited for: the window closes as it is closed once more.
 */
export async function withProgress<T, P extends Progress = Progress>(title: string, run: (w: Work<P>) => Promise<T>, o: ProgressOptions<P> = {}): Promise<T> {
  const stop = new AbortController()
  const use = create<Shown<P>>(() => ({ now: undefined, canceled: false, over: false }))
  const started = performance.now()
  let leave = (_: Error): void => undefined, canceled = Infinity
  const left = new Promise<never>((_, no) => { leave = no })
  left.catch(() => undefined)
  const cancel = () => {
    // not by the same press, held or doubled
    if (performance.now() - canceled > AGAIN) return leave(Object.assign(new Error('Canceled'), { name: 'AbortError' }))
    if (stop.signal.aborted) return
    canceled = performance.now()
    stop.abort()
    use.setState({ canceled: true })
  }
  const open = () => void ask<void>((done) => <Running title={title} use={use} o={o} started={started} onCancel={cancel} onOver={() => done()} />)
  const timer = o.delay !== undefined && o.delay > 0 ? setTimeout(open, o.delay) : (open(), undefined)
  try {
    return await Promise.race([run({ signal: stop.signal, onProgress: (now) => use.setState({ now }) }), left])
  } finally {
    clearTimeout(timer)
    use.setState({ over: true })
  }
}
/** The same, for work whose failure is only to be told: it is shown under the work's title. Undefined when it failed or was canceled. */
export async function working<T, P extends Progress = Progress>(title: string, run: (w: Work<P>) => Promise<T>, o?: ProgressOptions<P>): Promise<T | undefined> {
  let signal: AbortSignal | undefined
  try {
    return await withProgress(title, (w: Work<P>) => {
      signal = w.signal
      return run(w)
    }, o)
  } catch (e) {
    if (!signal?.aborted && !isCancel(e)) await showError(title, e)
    return undefined
  }
}
