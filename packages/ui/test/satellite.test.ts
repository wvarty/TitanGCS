import { afterEach, expect, it, vi } from 'vitest'
import { airOfWorld, cloudOf, coverAt, glintAt, loadSatellite, lowByNight, maskedCloud, newestOf, overhead, scattered, satelliteFor, sharesOf, sunOver, temperatures, thickOf, tilesOf, usualAir } from '../src/map/satellite.ts'
import { skyReading, weatherGrid, type Reading, worldArea } from '../src/map/weather.ts'

afterEach(() => vi.unstubAllGlobals())

it('picks the satellite over a place, and none where they see it from too low', () => {
  expect(satelliteFor(-27.7, 153.2)?.name).toBe('Himawari')
  expect(satelliteFor(21, -157)?.name).toBe('GOES-West')
  expect(satelliteFor(40, -75)?.name).toBe('GOES-East')
  expect(satelliteFor(-17, -179)?.name).toBe('Himawari') // over the date line
  expect(satelliteFor(51.5, 0)).toMatchObject({ name: 'Meteosat', workspace: 'msg_fes' })
  expect(satelliteFor(50.4, 30.5)).toMatchObject({ name: 'Meteosat', workspace: 'msg_iodc' })
  expect(satelliteFor(80, 140)).toBeUndefined()
  // the cloud mask ends at 65 degrees, with teeth
  expect(satelliteFor(62, 0)).toMatchObject({ name: 'Meteosat' })
  expect(satelliteFor(66, 0)).toBeUndefined()
})

it('reads the temperature from the colors of the infrared', () => {
  const t = temperatures([191, 191, 191, 255, 61, 61, 61, 255, 0, 204, 227, 255, 0, 0, 0, 0], 4)
  expect(t[0]).toBeCloseTo(-16.35)
  expect(t[1]).toBeCloseTo(33.65)
  expect(t[2]).toBeLessThan(-20)
  expect(t[3]).toBeNaN()
})

it('takes the gray inside the red of a storm as its coldest, and the gray after the blue as ground', () => {
  const red = [230, 0, 0, 255], gray = [27, 27, 27, 255], yellow = [255, 230, 0, 255], blue = [0, 204, 227, 255], ground = [61, 61, 61, 255]
  const t = temperatures([red, gray, red, yellow, blue, ground].flat(), 6)
  expect(t[1]).toBeLessThan(-70)
  expect(t[5]).toBeCloseTo(33.65)
  // a small storm with nothing between it and the ground: that isn't cold to the end of the row
  const small = temperatures([ground, red, ground, ground, ground, ground].flat(), 6)
  expect([...small.slice(2)].every((v) => v > 30)).toBe(true)
})

it('tells cloud from ground by the air temperature, and low cloud by daylight', () => {
  expect(cloudOf(24, 25)).toBe(0)
  expect(cloudOf(-40, 25)).toBe(1)
  expect(cloudOf(-12, -10)).toBe(0) // cold ground is no cloud
  expect(cloudOf(18, 23)).toBe(0) // low cloud by night
  expect(cloudOf(18, 23, 170)).toBe(1) // and by day
  expect(cloudOf(40, 30, 170)).toBe(0) // a salt lake
})

it('tells a thin veil high up from cloud that hides the sky, as both are cold', () => {
  expect(cloudOf(-25, 30, 20)).toBe(1)
  expect(thickOf(-25, 30, 20, 1)).toBe(0) // dark in daylight: a veil
  expect(thickOf(15, 30, 170, 1)).toBe(1) // cumulus
  expect(thickOf(-60, 30, 60, 0)).toBe(1) // a storm, by night too
  expect(thickOf(-25, 30, 0, 0)).toBeCloseTo(0.7) // by night it can't be told
})

it('sees small clouds with gaps between them, which are little brighter than the ground', () => {
  // Brisbane under broken cumulus, December 28, 2026, 02:10 UTC: 32 degrees at the ground
  expect(thickOf(21, 32, 62, 1)).toBeGreaterThan(0.4)
  expect(thickOf(21, 32, 21, 1)).toBeLessThan(0.05)
  expect(cloudOf(38, 32, 75)).toBe(0) // dry ground is as bright, and hot
})

it('finds scattered clouds by what is brighter than the ground around', () => {
  expect(scattered(35, 11)).toBeGreaterThan(0.45)
  expect(scattered(5, 11)).toBe(0) // the ground itself
  expect(scattered(60, -8)).toBe(0) // a hot roof or sand
})

it('takes EUMETSAT at its word on what is cloud, and the infrared only shades it', () => {
  const mask = [255, 255, 255, 255, 255, 255, 255, 255, 0, 192, 0, 255, 0, 0, 0, 0], infrared = [230, 230, 230, 255, 60, 60, 60, 255, 230, 230, 230, 255, 0, 0, 0, 255]
  expect([...maskedCloud(mask, infrared)]).toEqual([1, 0.5, 0, NaN])
  expect(maskedCloud(mask, undefined)[1]).toBeCloseTo(0.8)
})

it('asks EUMETSAT for the newest time by name', async () => {
  expect(newestOf('<Dimension name="time" default="2026-12-28T01:00:00Z" units="ISO8601">')).toBe(Date.parse('2026-12-28T01:00:00Z'))
  expect(newestOf('<ServiceException/>')).toBeNaN()
  serve({})
  const asked: string[] = []
  vi.stubGlobal('fetch', async (url: string) => {
    asked.push(url)
    return { ok: true, text: async () => '<Dimension name="time" default="2026-12-28T01:00:00Z">', blob: async () => 255 }
  })
  const london = weatherGrid(0.4997, 0.3325, 0.001)
  const satellite = await loadSatellite(london, rows, new AbortController().signal, now)
  expect(satellite).toMatchObject({ frames: [{ name: 'Meteosat', source: 'EUMETSAT', utc: '01:00' }] })
  expect(coverAt(satellite!, 0.4997, 0.3325)).toBe(100)
  expect(asked.slice(1).every((u) => new URL(u).searchParams.get('time') === '2026-12-28T01:00:00Z')).toBe(true)
})

it('knows how high the sun is', () => {
  expect(sunOver(Date.parse('2026-06-21T12:00:00Z'), 23.4, 0)).toBeCloseTo(1, 2)
  expect(sunOver(Date.parse('2026-12-21T12:00:00Z'), 51.5, 0)).toBeCloseTo(Math.sin(15.1 * Math.PI / 180), 1)
  expect(sunOver(Date.parse('2026-12-28T01:00:00Z'), 50, 30)).toBeLessThan(-0.4)
  expect(sunOver(Date.parse('2026-12-28T02:00:00Z'), -27.7, 153)).toBeGreaterThan(0.98)
})

it('takes no sun that shines on the sea for cloud', () => {
  // January 2, 2027, 10:10 UTC: the sun is over 28.5 east, and Himawari saw it in the Indian Ocean half way to it, as bright as cloud
  const rad = Math.PI / 180, sun = [Math.cos(-22.95 * rad) * Math.cos(28.5 * rad), Math.cos(-22.95 * rad) * Math.sin(28.5 * rad), Math.sin(-22.95 * rad)] as const
  expect(glintAt(sun, -19, 92, 140.7)).toBeGreaterThan(0.99)
  expect(glintAt(sun, 25, 92, 140.7)).toBeLessThan(0.02)
  expect(glintAt(sun, -17, 150, 140.7)).toBeLessThan(0.02)
  // and the one in the Atlantic, which GOES-East saw
  expect(glintAt(sun, -17, -30, -75.2)).toBeGreaterThan(0.99)
})

it('has the sea as dark with the sun low, and by both kinds of picture', () => {
  // open sea with the sun overhead and at 0.3 of that, by Himawari and by GOES, whose pictures have the roots: it was cloud at dawn
  for (const [pixel, sun, root] of [[8, 1, false], [8, 0.3, false], [47, 1, true], [47, 0.3, true]] as const) expect(overhead(pixel, sun, root)).toBeLessThan(12)
  // and a bright cloud, 212 by the one and 176 by the other
  expect(overhead(212, 1, true)).toBeCloseTo(overhead(176, 1), -1)
  expect(overhead(66, 0.3)).toBeGreaterThan(150)
})

it('sees fog by night in the blue of GeoColor, and not in lights, sea or high cloud', () => {
  expect(lowByNight(59, 106)).toBeGreaterThan(0.9)
  expect(lowByNight(114, 32)).toBe(0)
  expect(lowByNight(9, 28)).toBe(0)
  expect(lowByNight(131, 140)).toBe(0)
})

it('puts the satellites together on a wide map, each where it sees best', async () => {
  const [himawari, west, east, zero, indian] = [sharesOf(-27, 150), sharesOf(20, -150), sharesOf(0, -75), sharesOf(50, 0), sharesOf(20, 60)]
  expect([himawari[0], west[1], east[2], zero[3], indian[4]]).toEqual([1, 1, 1, 1, 1])
  const between = sharesOf(0, 22.75) // half way from the one Meteosat to the other
  expect(between[3]).toBeCloseTo(0.5)
  expect(between[4]).toBeCloseTo(0.5)
  expect(sharesOf(82, 0)).toEqual([0, 0, 0, 0, 0])
  // where Meteosat's mask ends Himawari has all of it already, and there is no edge
  const along = [90, 91, 92, 93, 94].map((lng) => sharesOf(48, lng))
  expect(along[0]).toEqual([0, 0, 0, 0, 1])
  expect(along[2]![0]).toBeGreaterThan(0.2)
  expect(along[2]![4]).toBeGreaterThan(0.1)
  expect(along.at(-1)).toEqual([1, 0, 0, 0, 0])
  for (const s of along) expect(s[0]! + s[4]!).toBeCloseTo(1)

  // Australia with the ocean around it, at zoom 3: it was the forecast's clouds (by the maintainer)
  serve({ infrared: '2026-12-28T00:40:00Z', visible: '2026-12-28T00:40:00Z' })
  const tiles = fetch
  vi.stubGlobal('fetch', async (url: string) => {
    if (url.includes('open-meteo')) return { ok: true, json: async () => Array.from({ length: 180 }, () => ({ current: { temperature_2m: 25 } })) }
    if (url.includes('GetCapabilities')) return { ok: true, text: async () => '<Dimension name="time" default="2026-12-28T01:00:00Z">' }
    return url.includes('eumetsat') ? { ok: true, blob: async () => 255 } : tiles(url)
  })
  const wide = weatherGrid(0.9257, 0.5803, 0.46)
  const satellite = await loadSatellite(wide, wide.points.map(() => rows[0]!), new AbortController().signal, now, await airOfWorld(now))
  expect(satellite!.frames.map((f) => f.name)).toEqual(expect.arrayContaining(['Himawari', 'GOES-West', 'Meteosat']))
  expect(coverAt(satellite!, 0.9257, 0.5803)).toBeGreaterThan(90)
})

it('covers a grid with a few tiles at any zoom', () => {
  for (const span of [0.00001, 0.01, 0.03, 0.08]) {
    const grid = weatherGrid(0.93, 0.58, span), t = tilesOf(grid)
    expect(t.across * t.down).toBeLessThanOrEqual(16)
    expect(t.x / t.n).toBeLessThanOrEqual(grid.left + ((grid.size - 1) / 2 - 1.5) * grid.step)
    expect((t.x + t.across) / t.n).toBeGreaterThanOrEqual(grid.left + ((grid.size - 1) / 2 + 1.5) * grid.step)
  }
})

function serve(times: Record<string, string>, missing = 'none') {
  const asked: string[] = []
  vi.stubGlobal('fetch', async (url: string) => {
    asked.push(url)
    const infrared = url.includes('Infrared'), time = times[infrared ? 'infrared' : 'visible']
    return { ok: time !== undefined && !url.includes(missing), headers: new Headers({ 'layer-time-actual': time ?? '' }), blob: async () => (infrared ? 191 : 30) }
  })
  vi.stubGlobal('createImageBitmap', async (gray: number) => ({ gray, close() {} }))
  vi.stubGlobal('OffscreenCanvas', class {
    getContext() {
      let gray = 0
      return { drawImage(i: { gray: number }) { gray = i.gray }, getImageData: (_x: number, _y: number, width: number, height: number) => ({ data: new Uint8ClampedArray(width * height * 4).map((_, i) => (i % 4 === 3 ? 255 : gray)) }) }
    }
  })
  return asked
}
const grid = weatherGrid(0.9257, 0.5803, 0.001)
const rows = grid.points.map((): Reading => ({ time: 0, wind: 0, from: 0, cloud: 10, rain: 0, temp: 25, base: 500, minutes: 15, utc: '' }))
const now = Date.parse('2026-12-28T01:15:00Z')

it('asks for both pictures of the one time that they share, and gives the sky its cloud', async () => {
  const asked = serve({ infrared: '2026-12-28T00:40:00Z', visible: '2026-12-28T00:20:00Z' })
  const satellite = await loadSatellite(grid, rows, new AbortController().signal, now)
  expect(satellite).toMatchObject({ frames: [{ name: 'Himawari', utc: '00:20' }] })
  expect(asked.slice(2).every((u) => u.includes('/2026-12-28T00:20:00Z/'))).toBe(true)
  expect(satellite!.pixels.every((v, i) => i % 4 >= 2 || v === 255)).toBe(true)
  expect(skyReading(true, { grid, rows }, coverAt(satellite!, 0.9257, 0.5803))?.cloud).toBe(100)
})

it('takes the frame before one that is not all there yet', async () => {
  serve({ infrared: '2026-12-28T00:40:00Z', visible: '2026-12-28T00:40:00Z' }, 'Infrared/default/2026-12-28T00:40:00Z')
  expect((await loadSatellite(grid, rows, new AbortController().signal, now))?.frames[0]?.utc).toBe('00:30')
})

it('has a satellite in the picture of the world that one of its tiles is missing of', async () => {
  serve({ infrared: '2026-12-28T00:40:00Z', visible: '2026-12-28T00:40:00Z' }, 'Level6/2/1/0.png')
  const world = await loadSatellite(worldArea(), undefined, new AbortController().signal, now)
  expect(world?.frames.map((f) => f.name)).toContain('GOES-West')
})

it('does without the forecast, by what is usual for the place', async () => {
  serve({ infrared: '2026-12-28T00:40:00Z', visible: '2026-12-28T00:40:00Z' })
  const satellite = await loadSatellite(grid, undefined, new AbortController().signal, now)
  expect(coverAt(satellite!, 0.9257, 0.5803)).toBeGreaterThan(50)
  const january = Date.parse('2026-01-15T00:00:00Z'), july = Date.parse('2026-07-15T00:00:00Z')
  expect(usualAir(0, january)).toBeCloseTo(27, 0)
  expect(usualAir(-30, january)).toBeGreaterThan(usualAir(-30, july))
  expect(usualAir(50, july)).toBeGreaterThan(usualAir(50, january))
})

it('does without the visible one, and takes no old frame', async () => {
  serve({ infrared: '2026-12-28T00:40:00Z' })
  expect((await loadSatellite(grid, rows, new AbortController().signal, now))?.frames[0]?.utc).toBe('00:40')
  serve({ infrared: '2026-12-27T20:00:00Z' })
  expect(await loadSatellite(grid, rows, new AbortController().signal, now)).toBeUndefined()
})
