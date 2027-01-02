/**
 * What draws a map rests while its screen is out of sight (map/sight.ts), and draws again only as something changed: the shapes
 * at a height (map/scene3d.ts set) and the clouds' drift (map/drift.ts).
 */
import type { Map as GlMap } from 'maplibre-gl'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { setScreenInSight, type Sight } from '../src/shell/shown.ts'
import { driftDelay, pixelsOnSheet, type Lens } from '../src/map/drift.ts'
import { Scene3D, type Line3 } from '../src/map/scene3d.ts'
import { drawInSight, frameLoop, keepInSight, mapSight, repaint, setMapSight, type Frames } from '../src/map/sight.ts'

/** A screen that is put in and out of sight by the test. */
function screen(on = true) {
  const heard = new Set<(shown: boolean) => void>()
  const sight: Sight & { turn(to: boolean): void } = {
    screen: 'fly',
    shown: () => on,
    onChange: (l) => {
      heard.add(l)
      return () => { heard.delete(l) }
    },
    turn: (to) => {
      if (to === on) return
      on = to
      for (const l of [...heard]) l(on)
    },
  }
  return sight
}
/** Frames that come when the test says. */
function clock() {
  let next = 1, time = 0
  const asked = new Map<number, (now: number) => void>()
  const frames: Frames & { frame(): void; waiting(): number } = {
    request: (each) => {
      asked.set(next, each)
      return next++
    },
    cancel: (id) => { asked.delete(id) },
    now: () => time,
    frame: () => {
      time += 8
      const now = [...asked.values()]
      asked.clear()
      for (const each of now) each(time)
    },
    waiting: () => asked.size,
  }
  return frames
}

describe('a loop over the frames', () => {
  it('goes every frame while its screen is in sight, and asks for none while it is not', () => {
    const sight = screen(), frames = clock(), calls: boolean[] = []
    const loop = frameLoop(sight, (_, back) => calls.push(back), undefined, frames)
    frames.frame()
    frames.frame()
    expect(calls).toEqual([false, false])
    sight.turn(false)
    // the frame it had asked for is given back
    expect(frames.waiting()).toBe(0)
    frames.frame()
    expect(calls).toHaveLength(2)
    loop.stop()
  })
  it('goes at once as its screen is back, before the next frame, saying so; then every frame', () => {
    const sight = screen(false), frames = clock(), calls: boolean[] = []
    const loop = frameLoop(sight, (_, back) => calls.push(back), undefined, frames)
    frames.frame()
    expect(calls).toEqual([])
    sight.turn(true)
    expect(calls).toEqual([true])
    frames.frame()
    expect(calls).toEqual([true, false])
    // out and in again before a frame: once at once, and not twice a frame after
    sight.turn(false)
    sight.turn(true)
    frames.frame()
    expect(calls).toEqual([true, false, true, false])
    loop.stop()
  })
  it('rests while what it is for is not there, and goes again when woken', () => {
    const sight = screen(), frames = clock()
    let planes = 0, calls = 0
    const loop = frameLoop(sight, () => calls++, () => planes > 0, frames)
    frames.frame()
    expect([calls, frames.waiting()]).toEqual([0, 0])
    planes = 2
    loop.wake()
    loop.wake()
    expect(frames.waiting()).toBe(1)
    frames.frame()
    frames.frame()
    expect(calls).toBe(2)
    planes = 0
    frames.frame()
    expect([calls, frames.waiting()]).toEqual([2, 0])
    // nor at once as its screen comes back, while there is nothing
    sight.turn(false)
    sight.turn(true)
    expect(calls).toBe(2)
    loop.stop()
  })
  it('stops for good', () => {
    const sight = screen(), frames = clock()
    let calls = 0
    const loop = frameLoop(sight, () => calls++, undefined, frames)
    loop.stop()
    frames.frame()
    sight.turn(false)
    sight.turn(true)
    loop.wake()
    expect([calls, frames.waiting()]).toEqual([0, 0])
  })
  it('keeps what goes wrong at once to itself, and not to the screen that was changed', () => {
    const later: (() => void)[] = []
    vi.stubGlobal('queueMicrotask', (f: () => void) => later.push(f))
    try {
      const sight = screen(false), frames = clock()
      const loop = frameLoop(sight, () => { throw new Error('drawn wrong') }, undefined, frames)
      expect(() => sight.turn(true)).not.toThrow()
      expect(later).toHaveLength(1)
      expect(() => later[0]!()).toThrow('drawn wrong')
      // and it goes on
      expect(frames.waiting()).toBe(1)
      loop.stop()
    } finally {
      vi.unstubAllGlobals()
    }
  })
})

/** A map that counts how often it is asked to draw, on a screen the test puts in and out of sight. */
function fakeMap(sight = screen(), renderer = 'ANGLE (Intel, Intel(R) Arc(TM) Direct3D11)') {
  const gl = { getExtension: () => ({ UNMASKED_RENDERER_WEBGL: 1 }), getParameter: () => renderer }
  const map = { getCanvas: () => ({ getContext: () => gl }), triggerRepaint: vi.fn(), getLayer: () => undefined, addLayer: () => undefined }
  setMapSight(map as unknown as GlMap, sight)
  return { map: map as unknown as GlMap & { triggerRepaint: ReturnType<typeof vi.fn> }, sight }
}

describe('a map out of sight', () => {
  it('is drawn only while in sight; one no screen holds goes by the window', () => {
    const { map, sight } = fakeMap()
    repaint(map)
    sight.turn(false)
    repaint(map)
    expect(map.triggerRepaint).toHaveBeenCalledTimes(1)
    expect(mapSight({} as GlMap).screen).toBeUndefined()
  })
  it('moves and is drawn while a picture is taken of it, as it is now, and rests again after', () => {
    const { map } = fakeMap(screen(false)), frames = clock(), calls: boolean[] = []
    const loop = frameLoop(mapSight(map), (_, back) => calls.push(back), undefined, frames)
    const release = keepInSight(map)
    expect(calls).toEqual([true])
    repaint(map)
    expect(map.triggerRepaint).toHaveBeenCalledTimes(1)
    frames.frame()
    expect(calls).toEqual([true, false])
    release()
    expect(frames.waiting()).toBe(0)
    repaint(map)
    expect(map.triggerRepaint).toHaveBeenCalledTimes(1)
    loop.stop()
  })
  it('is not drawn for what MapLibre asks itself, but once as it is back, and for a picture of it', () => {
    const { map, sight } = fakeMap(screen()), draw = vi.mocked(map.triggerRepaint), off = drawInSight(map)
    map.triggerRepaint()
    expect(draw).toHaveBeenCalledTimes(1)
    sight.turn(false)
    // a line that is changed, a tile that came
    map.triggerRepaint()
    map.triggerRepaint()
    expect(draw).toHaveBeenCalledTimes(1)
    sight.turn(true)
    expect(draw).toHaveBeenCalledTimes(2)
    sight.turn(false)
    const release = keepInSight(map)
    map.triggerRepaint()
    expect(draw).toHaveBeenCalledTimes(4)
    release()
    map.triggerRepaint()
    off()
    sight.turn(true)
    expect(draw).toHaveBeenCalledTimes(4)
  })
  it.each([
    ['ANGLE (Google, Vulkan 1.3.0 (SwiftShader Device (Subzero)), SwiftShader driver)', 4, 5], ['ANGLE (Microsoft, Microsoft Basic Render Driver Direct3D11)', 2, 5],
    ['ANGLE (Google, Vulkan 1.3.0 (SwiftShader Device (Subzero)), SwiftShader driver)', 16, 101], ['ANGLE (Intel, Intel(R) UHD Graphics Direct3D11)', 4, 101],
  ])('is drawn four times a second only where few cores do it: %s, %i', (renderer, cores, times) => {
    vi.useFakeTimers()
    vi.stubGlobal('navigator', { hardwareConcurrency: cores })
    const { map, sight } = fakeMap(screen(), renderer), draw = vi.mocked(map.triggerRepaint), off = drawInSight(map)
    // each 10 ms, for a second
    for (let i = 0; i <= 100; i++) {
      map.triggerRepaint()
      if (i < 100) vi.advanceTimersByTime(10)
    }
    expect(draw).toHaveBeenCalledTimes(times)
    // what was asked for last is drawn too, and not once it is out of sight or taken away
    map.triggerRepaint()
    sight.turn(false)
    vi.advanceTimersByTime(1000)
    expect(draw.mock.calls.length - times).toBe(cores > 4 || renderer.includes('Intel') ? 1 : 0)
    sight.turn(true)
    const drawn = draw.mock.calls.length
    map.triggerRepaint()
    off()
    vi.advanceTimersByTime(1000)
    expect(draw.mock.calls.length - drawn).toBe(cores > 4 || renderer.includes('Intel') ? 1 : 0)
  })
  it('goes on behind another screen with four pictures a second, and is drawn at once for a picture of it and as that screen goes', () => {
    vi.useFakeTimers()
    const { map } = fakeMap(), draw = vi.mocked(map.triggerRepaint), off = drawInSight(map)
    try {
      setScreenInSight('plan')
      for (let i = 0; i <= 100; i++) {
        map.triggerRepaint()
        if (i < 100) vi.advanceTimersByTime(10)
      }
      expect(draw).toHaveBeenCalledTimes(5)
      const release = keepInSight(map)
      map.triggerRepaint()
      expect(draw).toHaveBeenCalledTimes(6)
      release()
      map.triggerRepaint()
      expect(draw).toHaveBeenCalledTimes(6)
      setScreenInSight('fly')
      expect(draw).toHaveBeenCalledTimes(7)
    } finally {
      off()
      setScreenInSight('all')
    }
  })
  it('stays in sight until the last picture is done, and tells nothing that was in sight already', () => {
    const { map, sight } = fakeMap(screen(false)), heard: boolean[] = []
    const off = mapSight(map).onChange((on) => heard.push(on))
    const one = keepInSight(map), two = keepInSight(map)
    one()
    one()
    expect(mapSight(map).shown()).toBe(true)
    two()
    expect(heard).toEqual([true, false])
    sight.turn(true)
    keepInSight(map)()
    sight.turn(false)
    expect(heard).toEqual([true, false, true, false])
    off()
    // a map no screen holds goes by the window, and a picture of it changes nothing
    expect(() => keepInSight({} as GlMap)()).not.toThrow()
  })
})

describe('the shapes at a height', () => {
  const going = (lat: number, alt = 100, color = '#ff0000'): { lines: Line3[] } => ({ lines: [{ path: [{ lat, lng: 8, alt }, { lat: 47.01, lng: 8, alt: 120 }], color, width: 3 }] })
  it('are drawn once for what is given every frame the same, as the line to where a vehicle goes', () => {
    const { map } = fakeMap(), scene = new Scene3D(map)
    for (let i = 0; i < 5; i++) scene.set('going', going(47))
    expect(map.triggerRepaint).toHaveBeenCalledTimes(1)
  })
  it('are drawn again as a point moves by more than about a centimeter, or anything else changes', () => {
    const { map } = fakeMap(), scene = new Scene3D(map)
    scene.set('going', going(47))
    scene.set('going', going(47 + 2e-7))
    expect(map.triggerRepaint).toHaveBeenCalledTimes(2)
    scene.set('going', going(47 + 2e-7, 100.2))
    expect(map.triggerRepaint).toHaveBeenCalledTimes(3)
    scene.set('going', going(47 + 2e-7, 100.2, '#00ff00'))
    expect(map.triggerRepaint).toHaveBeenCalledTimes(4)
  })
  it('are not drawn for less, until what has added up since they were is more', () => {
    const { map } = fakeMap(), scene = new Scene3D(map)
    scene.set('going', going(47))
    scene.set('going', going(47 + 0.6e-7))
    expect(map.triggerRepaint).toHaveBeenCalledTimes(1)
    scene.set('going', going(47 + 1.2e-7))
    expect(map.triggerRepaint).toHaveBeenCalledTimes(2)
  })
  it('ask for no picture while the map is out of sight, and one as they are taken away', () => {
    const { map, sight } = fakeMap(), scene = new Scene3D(map)
    sight.turn(false)
    scene.set('track', going(47))
    scene.set('track', going(48))
    expect(map.triggerRepaint).not.toHaveBeenCalled()
    sight.turn(true)
    scene.set('track', undefined)
    scene.set('track', undefined)
    expect(map.triggerRepaint).toHaveBeenCalledTimes(1)
  })
})

describe("the clouds' drift", () => {
  const lens = (pitch: number, roll = 0): Lens => ({ pitch, roll, fov: 36.87, width: 1600, height: 900 })
  const sheet = { above: 1500, speed: 10 }
  it('draws nothing again for clouds the camera cannot look up to, as from the tilted map', () => {
    expect(pixelsOnSheet(1500, lens(50))).toBe(0)
    expect(driftDelay([sheet], lens(50))).toBe(Infinity)
    expect(driftDelay([], lens(85))).toBe(Infinity)
  })
  it('draws them again as the nearest seen has moved by half a pixel', () => {
    const chase = driftDelay([sheet], lens(84))
    const px = pixelsOnSheet(1500, lens(84))
    expect(chase).toBeCloseTo((1000 * 0.5) / (10 * px), 6)
    // more often looking higher up, rolled so that a corner is, or at clouds that are nearer or faster
    expect(driftDelay([sheet], lens(120))).toBeLessThan(chase)
    expect(driftDelay([sheet], lens(84, 60))).toBeLessThan(chase)
    expect(driftDelay([{ above: 750, speed: 10 }], lens(84))).toBeCloseTo(chase / 2, 6)
    expect(driftDelay([sheet, { above: 1500, speed: 20 }], lens(84))).toBeCloseTo(chase / 2, 6)
  })
  it('draws them less often than every 120 ms behind a vehicle that stands still, which it did before', () => {
    // Chase's place, the lowest layer 1500 m over the ground and its fastest pattern
    expect(driftDelay([{ above: 1500, speed: Math.hypot(7, 2) * 1.4 }], lens(90 - 5.7))).toBeGreaterThan(150)
  })
  it('has a meter of a sheet straight over the eye at most as many pixels as the picture has at that distance', () => {
    const focal = 450 / Math.tan((36.87 * Math.PI) / 360)
    // looking up, the sheet straight over the eye is in the picture: no nearer place of it is
    expect(pixelsOnSheet(1000, lens(170))).toBeGreaterThanOrEqual(focal / 1000)
    expect(pixelsOnSheet(1000, lens(170))).toBeLessThan((2 * focal) / 1000)
  })
})

afterEach(() => { vi.restoreAllMocks() })
