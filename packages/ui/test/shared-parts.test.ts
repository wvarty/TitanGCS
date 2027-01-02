/** The logic of the shared interface parts: link quality, following and polling a host, long work, the clipboard, the tree's search. */
import type { ReactElement } from 'react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const world = vi.hoisted(() => ({
  opened: [] as { props: Record<string, unknown>; closed: boolean }[],
  errors: [] as [string, unknown][],
  copied: [] as string[],
  copyFails: false,
}))
vi.mock('../src/components/dialogs.tsx', () => ({
  ask: (render: (done: () => void) => unknown) => new Promise<void>((resolve) => {
    const shown = { props: {} as Record<string, unknown>, closed: false }
    const el = render(() => {
      shown.closed = true
      resolve()
    }) as ReactElement<Record<string, unknown>>
    shown.props = el.props
    world.opened.push(shown)
  }),
  showError: (title: string, e: unknown) => {
    world.errors.push([title, e])
    return Promise.resolve()
  },
}))
vi.mock('../src/stores/clients.ts', () => ({
  desktop: {
    call: (method: string, p: { text: string }) => {
      if (method !== 'clipboard.write') return Promise.reject(new Error(`Not ${method}`))
      if (world.copyFails) return Promise.reject(new Error('No clipboard'))
      world.copied.push(p.text)
      return Promise.resolve()
    },
  },
  link: {},
}))
const { LINK_STEPS, linkLevel, qualityTone } = await import('../src/connection/format.ts')
const { followHost, poll } = await import('../src/stores/follow.ts')
const { isCancel, withProgress, working } = await import('../src/components/progress.tsx')
const { toClipboard } = await import('../src/components/clipboard.ts')
const { useToasts } = await import('../src/components/toasts.ts')
const { treeMatches } = await import('../src/components/Tree.tsx')
const { samePorts } = await import('../src/connection/ports.ts')

beforeEach(() => {
  vi.useFakeTimers()
  world.opened = []
  world.errors = []
  world.copied = []
  world.copyFails = false
  useToasts.setState({ toasts: [] })
})
afterEach(() => { vi.useRealTimers() })

describe('link quality', () => {
  it('lights a bar above 20, 50 and 80 percent', () => {
    const lit = (q: number) => LINK_STEPS.filter((past) => q > past).length
    expect([lit(0), lit(20), lit(21), lit(50), lit(51), lit(80), lit(81), lit(100)]).toEqual([0, 0, 1, 1, 2, 2, 3, 3])
  })
  it('is good from 80, a caution from 50 and bad under it, as the HUD says', () => {
    expect([100, 80, 79.9, 50, 49.9, 0].map(linkLevel)).toEqual([0, 0, 1, 1, 2, 2])
    expect([80, 50, 49].map(qualityTone)).toEqual(['gn', 'yl', 'rd'])
  })
})

describe('followHost', () => {
  it('listens before it asks, takes the answer and each event, and nothing once stopped', async () => {
    const order: string[] = [], taken: number[] = []
    let send: (v: number) => void = () => undefined
    let answer: (v: number) => void = () => undefined
    const stop = followHost<number>({
      listen: (take) => {
        order.push('listen')
        send = take
        return () => order.push('off')
      },
      ask: () => {
        order.push('ask')
        return new Promise((a) => { answer = a })
      },
      take: (v) => taken.push(v),
    })
    expect(order).toEqual(['listen', 'ask'])
    send(1)
    answer(2)
    await vi.advanceTimersByTimeAsync(0)
    send(3)
    stop()
    send(4)
    expect([taken, order.at(-1)]).toEqual([[1, 2, 3], 'off'])
  })
  it('drops an answer that comes after it was stopped', async () => {
    const taken: number[] = []
    let answer: (v: number) => void = () => undefined
    const stop = followHost<number>({ listen: () => () => undefined, ask: () => new Promise((a) => { answer = a }), take: (v) => taken.push(v) })
    stop()
    answer(1)
    await vi.advanceTimersByTimeAsync(0)
    expect(taken).toEqual([])
  })
  it('with a channel asks each time the process is attached, now if it is already', async () => {
    let asked = 0
    const attached: ((restarted: boolean) => void)[] = []
    const channel = { onAttach: (cb: (restarted: boolean) => void) => { attached.push(cb); cb(false); return () => void attached.splice(attached.indexOf(cb), 1) } }
    const stop = followHost<number>({ listen: () => () => undefined, ask: () => Promise.resolve(++asked), take: () => undefined, channel })
    expect(asked).toBe(1)
    attached[0]!(true)
    expect(asked).toBe(2)
    stop()
    expect(attached.length).toBe(0)
  })
  it('tells a failed ask, also one that throws before it has a promise', async () => {
    const failed: unknown[] = []
    followHost<number>({ listen: () => () => undefined, ask: () => Promise.reject(new Error('Down')), take: () => undefined, failed: (e) => failed.push(e) })
    followHost<number>({ listen: () => () => undefined, ask: () => { throw new Error('Not there') }, take: () => undefined, failed: (e) => failed.push(e) })
    await vi.advanceTimersByTimeAsync(0)
    expect(failed.map((e) => (e as Error).message)).toEqual(['Down', 'Not there'])
  })
})

describe('poll', () => {
  it('asks again its time after each answer, and stops', async () => {
    const at: number[] = [], taken: number[] = []
    const stop = poll(() => {
      at.push(Date.now())
      // the host takes 300 ms to answer
      return new Promise<number>((a) => setTimeout(() => a(at.length), 300))
    }, 1000, (v) => taken.push(v))
    const start = at[0]!
    await vi.advanceTimersByTimeAsync(2700)
    expect(at.map((t) => t - start)).toEqual([0, 1300, 2600])
    stop()
    await vi.advanceTimersByTimeAsync(5000)
    expect([at.length, taken]).toEqual([3, [1, 2]])
  })
})

describe('withProgress', () => {
  it('runs the work at once, shows its window, and closes it with the answer', async () => {
    let started = false
    const done = withProgress('Sort', () => {
      started = true
      return new Promise<number>((a) => setTimeout(() => a(5), 100))
    })
    expect([started, world.opened.length, world.opened[0]!.props['title']]).toEqual([true, 1, 'Sort'])
    await vi.advanceTimersByTimeAsync(100)
    await expect(done).resolves.toBe(5)
  })
  it('shows no window for work that is over before its delay', async () => {
    const done = withProgress('Get', () => new Promise<number>((a) => setTimeout(() => a(1), 300)), { delay: 400 })
    await vi.advanceTimersByTimeAsync(1000)
    await expect(done).resolves.toBe(1)
    expect(world.opened.length).toBe(0)
  })
  it('shows it after its delay for work that goes on', async () => {
    const done = withProgress('Get', () => new Promise<number>((a) => setTimeout(() => a(1), 1000)), { delay: 400 })
    await vi.advanceTimersByTimeAsync(399)
    expect(world.opened.length).toBe(0)
    await vi.advanceTimersByTimeAsync(1)
    expect(world.opened.length).toBe(1)
    await vi.advanceTimersByTimeAsync(600)
    await expect(done).resolves.toBe(1)
  })
  it('Cancel aborts the work\'s signal, and its error is thrown', async () => {
    let signal: AbortSignal | undefined
    const done = withProgress('Sort', (w) => {
      signal = w.signal
      return new Promise<number>((_, fail) => w.signal.addEventListener('abort', () => fail(new DOMException('Canceled', 'AbortError'))))
    })
    const failed = expect(done).rejects.toSatisfy(isCancel)
    ;(world.opened[0]!.props['onCancel'] as () => void)()
    expect(signal?.aborted).toBe(true)
    await failed
  })
  it('is closed by a second Cancel where the work does not stop, and not by a double press', async () => {
    let over = false
    const done = withProgress('Delete map tiles', () => new Promise<number>(() => undefined)).catch((e: unknown) => { over = true; return isCancel(e) })
    const cancel = world.opened[0]!.props['onCancel'] as () => void
    cancel()
    cancel()
    await vi.advanceTimersByTimeAsync(5000)
    expect(over).toBe(false)
    cancel()
    expect(await done).toBe(true)
  })
})

describe('working', () => {
  it('shows a failure under the work\'s title, and gives undefined', async () => {
    const e = new Error('No log')
    await expect(working('Sort', () => Promise.reject(e))).resolves.toBeUndefined()
    expect(world.errors).toEqual([['Sort', e]])
  })
  it('is quiet when it was canceled', async () => {
    const done = working('Sort', (w) => new Promise<number>((_, fail) => w.signal.addEventListener('abort', () => fail(new Error('Stopped')))))
    ;(world.opened[0]!.props['onCancel'] as () => void)()
    await expect(done).resolves.toBeUndefined()
    expect(world.errors).toEqual([])
  })
  it('gives the answer of work that went through', async () => {
    await expect(working('Sort', () => Promise.resolve('done'))).resolves.toBe('done')
  })
})

describe('toClipboard', () => {
  it('copies, and says so where it was asked to, one note in place of the last', async () => {
    toClipboard('-35.1, 149.2', 'Copied')
    toClipboard('-35.2, 149.3', 'Copied')
    toClipboard('quiet')
    await vi.advanceTimersByTimeAsync(0)
    expect(world.copied).toEqual(['-35.1, 149.2', '-35.2, 149.3', 'quiet'])
    expect(useToasts.getState().toasts.map((t) => [t.title, t.tone])).toEqual([['Copied', 'success']])
  })
  it('says nothing when it could not copy', async () => {
    const logged = vi.spyOn(console, 'error').mockImplementation(() => undefined)
    world.copyFails = true
    toClipboard('x', 'Copied')
    await vi.advanceTimersByTimeAsync(0)
    expect([useToasts.getState().toasts.length, logged.mock.calls.length]).toEqual([0, 1])
    logged.mockRestore()
  })
})

describe('the tree\'s search', () => {
  const group = { id: 'opt', label: 'Optional Hardware' }
  it('finds a line by its words, its group\'s and its own other words', () => {
    const page = { id: 'rtk', label: 'RTK/GPS Inject', words: 'GPS_INJECT_TO' }
    expect(['rtk', 'optional', 'gps_inject', 'compass'].map((w) => treeMatches(page, group, w))).toEqual([true, true, true, false])
  })
})

describe('the serial port list', () => {
  it('is the same where every port is', () => {
    const one = { path: 'COM5', description: 'Titan (COM5)' }
    expect(samePorts({ ports: [one], error: undefined }, { ports: [{ ...one }], error: undefined })).toBe(true)
    expect(samePorts({ ports: [one], error: undefined }, { ports: [], error: undefined })).toBe(false)
  })
})
