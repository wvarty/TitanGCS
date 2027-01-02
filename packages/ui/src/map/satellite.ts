import { smoothstep } from '@tgcs/core/util/math.ts'
import { fromDisk, toDisk } from './tile-disk.ts'
import { mayAsk, refused } from './weather-limits.ts'
import type { Grid, Reading } from './weather.ts'

// Clouds as the geostationary satellites see them: from NASA GIBS a frame every 10 minutes, some 40 to 60 minutes old, and
// from EUMETSAT (EUMETView) one every 15, some 30 to 45 minutes old.
// https://nasa-gibs.github.io/gibs-api-docs/access-basics/ - Web Mercator tiles of 256 pixels, y and x in that order.
const GIBS = 'https://gibs.earthdata.nasa.gov/wmts/epsg3857/best'
const EUMETSAT = 'https://view.eumetsat.int/geoserver'
const TILE = 256
const STRIDE = 4
/** how many pixels each way have one darkest */
const BLOCK = 16
/** the picture is of this many of the grid's cells each way: what the screen shows, where the grid goes on around it */
const NEAR = 3
/** the widest grid there is, whose cells are a quarter of the world: the screen can show all of it */
const WORLD = 1 / 4
/** the infrared goes no deeper, 2.4 km a pixel at the equator */
const DEEPEST = 6
/**
 * With wider cells one satellite doesn't see all of the map, and the air temperature between them says too little to tell
 * cloud from ground: all the satellites are put together then, with temperatures from around the world.
 */
const WIDE = 1 / 16
/** how low over the horizon a satellite may be, as the sine of its height: where it is the only one, and in a picture of all */
const LOW = Math.cos(68 * Math.PI / 180), LOWEST = Math.cos(76 * Math.PI / 180)
/** EUMETSAT's cloud mask ends sooner, and with teeth: it is whole up to here */
const MASKED = Math.cos(65 * Math.PI / 180)
/** where two satellites see a place nearly as well as each other, the one goes over into the other */
const SEAM = 0.08
/** the visible frame is used beside the infrared one if it is no older than this, in ms */
const APART = 40 * 60_000
/** a new frame comes this often, in ms */
const EVERY = 10 * 60_000
/** a frame older than this is no news, in ms */
const OLDEST = 3 * 3_600_000

/** `root`: its visible picture has the roots of the brightness, and the others' the brightness itself */
const satellites: ({ name: string; lng: number } & (Gibs | { workspace: string }))[] = [
  { name: 'Himawari', lng: 140.7, infrared: 'Himawari_AHI_Band13_Clean_Infrared', visible: 'Himawari_AHI_Band3_Red_Visible_1km' },
  { name: 'GOES-West', lng: -137.2, infrared: 'GOES-West_ABI_Band13_Clean_Infrared', night: 'GOES-West_ABI_GeoColor', visible: 'GOES-West_ABI_Band2_Red_Visible_1km', root: true },
  { name: 'GOES-East', lng: -75.2, infrared: 'GOES-East_ABI_Band13_Clean_Infrared', night: 'GOES-East_ABI_GeoColor', visible: 'GOES-East_ABI_Band2_Red_Visible_1km', root: true },
  { name: 'Meteosat', lng: 0, workspace: 'msg_fes' },
  { name: 'Meteosat', lng: 45.5, workspace: 'msg_iodc' },
]

/** `pixels` are cloud, whether it was seen, and how much of it is thick or low and not a veil high up, and whether it is a storm's, 0 to 255 each, `size` a side, over the square of the world at `left` and `top` */
export interface Satellite { frames: { name: string; source: string; utc: string }[]; level: number; left: number; top: number; span: number; size: number; pixels: Uint8Array<ArrayBuffer>; /** where its thunderstorms are, once they were looked for (lightning.ts) */ storms?: Float32Array }

/** The cloud over a place in percent: of the four pixels each way around it, 10 km with the map close. */
export function coverAt({ left, top, span, size, pixels }: Satellite, x: number, y: number): number | undefined {
  const cx = Math.floor((x - Math.round(x - left - span / 2) - left) / span * size), cy = Math.floor((y - top) / span * size)
  let sum = 0, seen = 0
  for (let j = Math.max(0, cy - 4); j <= Math.min(size - 1, cy + 4); j++) for (let i = Math.max(0, cx - 4); i <= Math.min(size - 1, cx + 4); i++) {
    const k = (j * size + i) * 4
    sum += pixels[k]! * pixels[k + 1]!
    seen += pixels[k + 1]!
  }
  return seen ? Math.round(sum / seen / 2.55) : undefined
}

/** The satellite that sees a place best, none where all of them see it from too low (the poles). */
export function satelliteFor(lat: number, lng: number) {
  return satellites.filter((s) => heightOf(s, lat, lng) > Math.max(LOW, lowestOf(s))).sort((a, b) => heightOf(b, lat, lng) - heightOf(a, lat, lng))[0]
}
type One = (typeof satellites)[number]
const heightOf = (s: { lng: number }, lat: number, lng: number) => Math.cos(lat * Math.PI / 180) * Math.cos((lng - s.lng) * Math.PI / 180)
const lowestOf = (s: One) => ('workspace' in s ? MASKED : LOWEST)
/** How much of its picture counts where it is so high, 0 to 1: toward its end, from 60 degrees on, it goes over into what there is beside it and under it. */
const countsAt = (s: One, height: number) => smoothstep(lowestOf(s), lowestOf(s) + ('workspace' in s ? 0.06 : 0.26), height)

/** How much of each satellite's picture a place takes, in the order of `satellites`; they add up to 1, or are all 0 near the poles. */
export function sharesOf(lat: number, lng: number): number[] {
  const sights = satellites.map((s) => { const h = heightOf(s, lat, lng); return h * countsAt(s, h) }), best = Math.max(...sights)
  if (best <= 0) return sights.map(() => 0)
  const shares = sights.map((h) => (h > 0 ? Math.max(0, h - best + SEAM) : 0)), sum = shares.reduce((a, b) => a + b)
  return shares.map((s) => s / sum)
}


/**
 * The temperature of each pixel in °C, from GIBS's colors (colormaps/v1.3/Clean_Longwave_Infrared_Window_Band.xml): gray
 * from 57 down to -19, colors under that, and gray again from -71 to -81, which only red leads to. NaN where nothing was seen.
 */
export function temperatures(rgba: ArrayLike<number>, width: number): Float32Array {
  const out = new Float32Array(rgba.length / 4)
  // where the gray after a red began: it is the coldest if red ends it too, and ground if it goes on to anything else,
  // as beside a storm that is a pixel or two large
  let red = false, from = -1
  for (let i = 0; i < out.length; i++) {
    if (i % width === 0) { red = false; from = -1 }
    const r = rgba[i * 4]!, g = rgba[i * 4 + 1]!, b = rgba[i * 4 + 2]!
    const seen = rgba[i * 4 + 3]! >= 128
    if (seen && Math.max(r, g, b) - Math.min(r, g, b) < 9) {
      out[i] = -16.35 - (r - 191) / 2.6
      if (red && from < 0) from = i
      continue
    }
    red = seen && r > 2 * g
    if (red && from >= 0) out.fill(-75, from, i)
    from = -1
    out[i] = !seen ? NaN : red ? -65 : -35
  }
  return out
}

type V3 = readonly [number, number, number]
const dot = (a: V3, b: V3): number => a[0] * b[0] + a[1] * b[1] + a[2] * b[2]
/** the way up at a place, from the middle of the Earth: to Greenwich on the equator, 90 degrees east of it, and north */
const upAt = (lat: number, lng: number): V3 => {
  const rad = Math.PI / 180, out = Math.cos(lat * rad)
  return [out * Math.cos(lng * rad), out * Math.sin(lng * rad), Math.sin(lat * rad)]
}
/** The way to the sun in the same axes: to a degree or so, from the day of the year. */
function sunAt(time: number): V3 {
  const rad = Math.PI / 180, days = time / 86_400_000 - 10957.5 // from noon of January 1, 2000
  const mean = (357.53 + 0.9856 * days) * rad, along = (280.46 + 0.9856474 * days + 1.915 * Math.sin(mean) + 0.02 * Math.sin(2 * mean)) * rad
  const right = Math.atan2(Math.cos(23.44 * rad) * Math.sin(along), Math.cos(along))
  return upAt(Math.asin(Math.sin(23.44 * rad) * Math.sin(along)) / rad, right / rad - 280.46 - 360.9856474 * days)
}
/** The sine of the sun's height over a place, 1 overhead and under 0 by night. */
export const sunOver = (time: number, lat: number, lng: number): number => dot(sunAt(time), upAt(lat, lng))

/** how far a geostationary satellite is from the middle of the Earth, in its radii */
const OUT = 6.61
/**
 * How much the sea shines at a place as a satellite sees it, 0 to 1: as a mirror does, where the sun and the satellite are on
 * opposite sides. The waves make a wide spot of it, as bright as cloud: 132 of 255 in its middle, 93 where they have to lean by 7.5
 * degrees, 42 at 12.5 and 16 at 17.5 (Himawari and GOES-East, January 2, 2027, 10:10 UTC).
 */
export function glintAt(sun: V3, lat: number, lng: number, satellite: number): number {
  const up = upAt(lat, lng), over = upAt(0, satellite), to = [OUT * over[0] - up[0], OUT * over[1] - up[1], -up[2]] as const, far = Math.hypot(...to)
  const half = [to[0] / far + sun[0], to[1] / far + sun[1], to[2] / far + sun[2]] as const, lean = dot(half, up) / Math.hypot(...half)
  return lean > 0 ? Math.exp((1 - 1 / lean ** 2) / 0.035) : 0
}

/** the light of the air itself, of 255: as much with the sun low as with it high, over dark sea all that is seen */
const AIR = 8
/** How bright a pixel of the visible picture would be with the sun overhead, by how high it is. `root`: the picture has the roots of that. */
export const overhead = (pixel: number, sun: number, root = false): number => Math.max(0, ((root ? pixel ** 2 / 255 : pixel) - AIR) / Math.max(0.3, sun) + AIR)

/** By night GeoColor paints low cloud and fog blue, where high cloud is gray and lights are orange: how much of it, 0 to 1. */
export const lowByNight = (red: number, blue: number) => smoothstep(22, 50, blue - red)

/**
 * Cloud by its brightness in daylight. Small clouds with gaps between them, less than a pixel wide, are hardly brighter than the
 * ground (40 to 75, where fields and sea have 20 to 30): they count where it is clearly colder than the air as well.
 */
const brightCloud = (visible: number, colder: number) => Math.max(smoothstep(60, 150, visible) * smoothstep(0, 4, colder), Math.min(0.8, Math.max(0, (visible - 20) / 70)) * smoothstep(3, 9, colder))

/** How much of a place small clouds cover, by how much brighter it is than the darkest around, unless it is warmer than the air: sand and towns are. */
export const scattered = (brighter: number, colder: number): number => 0.85 * Math.min(1, Math.max(0, (brighter - 8) / 45)) * smoothstep(0, 5, colder)

/**
 * How much cloud, 0 to 1: colder than the air at the ground, as high cloud is; or bright in daylight and no warmer than
 * it, as low cloud is, which leaves out salt lakes and sand. `visible` is as bright as it would be with the sun overhead, and `unsure` how far the air's temperature may be off.
 */
export function cloudOf(temperature: number, air: number, visible = 0, unsure = 0): number {
  const colder = air - temperature
  return Math.max(smoothstep(6 + unsure, 34 + unsure, colder), brightCloud(visible, colder))
}

/**
 * How much of a place has cloud that hides the sky, 0 to 1, and not only a thin veil high up, which is as cold but lets the
 * ground through: by day it is dark in the visible picture. By night there is only the cold to go by, and most of it is taken for
 * thick; a storm's is thick at any hour. `day` is 0 by night and 1 with the sun well up.
 */
export function thickOf(temperature: number, air: number, visible: number, day: number, unsure = 0): number {
  const colder = air - temperature, storm = smoothstep(58, 78, colder)
  const seen = brightCloud(visible, colder), guessed = 0.7 * smoothstep(6 + unsure, 34 + unsure, colder)
  return Math.max(storm, guessed + (seen - guessed) * day)
}

/** Whether a cloud is a thunderstorm's, 0 to 1: those reach up to where it is -60 °C, and hardly any other does; the ground at the poles is no storm. */
export const stormOf = (temperature: number, air: number): number => (1 - smoothstep(-62, -45, temperature)) * smoothstep(60, 80, air - temperature)

/** the air temperature between the grid's points; u and v in cells from the first */
function airAt(rows: Reading[], size: number, u: number, v: number): number {
  const x = Math.min(size - 1, Math.max(0, u)), y = Math.min(size - 1, Math.max(0, v))
  const i = Math.min(size - 2, Math.floor(x)), j = Math.min(size - 2, Math.floor(y)), a = x - i, b = y - j
  const t = (m: number, n: number) => rows[n * size + m]!.temp
  return (t(i, j) * (1 - a) + t(i + 1, j) * a) * (1 - b) + (t(i, j + 1) * (1 - a) + t(i + 1, j + 1) * a) * b
}

/** The tiles that cover the middle of a grid: `level`, the first of them and how many there are each way. */
export function tilesOf(grid: Pick<Grid, 'left' | 'top' | 'step' | 'size'>) {
  const cells = grid.step < WORLD ? NEAR : grid.size, span = grid.step * cells, out = (grid.size - cells - 1) / 2 * grid.step, left = grid.left + out, top = grid.top + out
  const level = Math.max(0, Math.min(DEEPEST, Math.floor(Math.log2(5 / span)))), n = 2 ** level
  const x = Math.floor(left * n), y = Math.floor(top * n)
  return { level, n, x, y, across: Math.floor((left + span) * n) - x + 1, down: Math.floor((top + span) * n) - y + 1, span, left, top }
}

/** whether it takes all the satellites to see a grid */
export const isWide = (grid: Pick<Grid, 'step'>): boolean => grid.step > WIDE

const zulu = (time: number) => new Date(time).toISOString().replace('.000Z', 'Z')
async function pixelsOf(picture: Blob, width: number, height: number): Promise<Uint8ClampedArray> {
  const image = await createImageBitmap(picture, { colorSpaceConversion: 'none', premultiplyAlpha: 'none' })
  const context = new OffscreenCanvas(width, height).getContext('2d', { willReadFrequently: true })!
  context.drawImage(image, 0, 0, width, height)
  image.close()
  return context.getImageData(0, 0, width, height).data
}

/** puts a tile in its place in the picture of all of them */
function lay(tile: Uint8ClampedArray, into: Uint8ClampedArray, width: number, x: number, y: number): void {
  for (let row = 0; row < TILE; row++) into.set(tile.subarray(row * TILE * 4, (row + 1) * TILE * 4), ((y * TILE + row) * width + x * TILE) * 4)
}

type Tile = { time: number; rgba: Uint8ClampedArray }
async function tile(layer: string, time: string, level: number, y: number, x: number, signal: AbortSignal): Promise<Tile | undefined> {
  const matrix = `GoogleMapsCompatible_Level${layer.includes('Infrared') ? 6 : 7}`
  const url = `${GIBS}/${layer}/default/${time}/${matrix}/${level}/${y}/${x}.png`, had = time === 'default' ? undefined : await fromDisk(url)
  const response = had ?? await fetch(url, { signal, credentials: 'omit' })
  if (!response.ok) return
  const actual = response.headers.get('layer-time-actual') ?? '', picture = await response.blob()
  // what it has for another time in its place is not that one's
  if (!had && Date.parse(actual) === Date.parse(time)) void toDisk(url, () => new Response(picture, { headers: { 'layer-time-actual': actual } }))
  return { time: Date.parse(actual), rgba: await pixelsOf(picture, TILE, TILE) }
}

type Tiles = ReturnType<typeof tilesOf>
type Gibs = { infrared: string; visible: string; night?: string; root?: boolean }
/** a frame's time and how much cloud each pixel of the tiles has, and how much that hides the sky, 0 to 1, NaN where nothing was seen */
type Picture = { time: number; cloud: Float32Array; thick: Float32Array; storm: Float32Array }
type Air = (x: number, y: number) => number
/** which of the tiles a satellite is asked for */
type Wanted = (x: number, y: number) => boolean

const latOf = (y: number) => Math.atan(Math.sinh(Math.PI * (1 - 2 * y))) * 180 / Math.PI

/**
 * The air at sea level by latitude and season, in °C, where nothing better is known: a curve through the yearly means (27 at
 * the equator, 20 at 30 degrees, 10 at 45, -1 at 60), which follows the sun north and south.
 */
export function usualAir(lat: number, time: number): number {
  const north = 6 * Math.cos((time / 86_400_000 - 10957.5 - 200) / 365.25 * 2 * Math.PI)
  return 27 - 40 * Math.abs(Math.sin((lat - north) * Math.PI / 180)) ** 2.5
}

// The air at the ground around the world, each 20 degrees by 15, for the maps too wide for the forecast's own grid. Open-Meteo
// counts every place and has a limit by the hour and the day, so it is asked for seldom and kept from one start to the next.
const EAST = 20, NORTH = 15, SOUTHMOST = -60, COLUMNS = 360 / EAST, ROWS = 10, KEY = 'weather-air'
let around: { time: number; temps: number[] | undefined } | undefined
let asking: Promise<void> | undefined
async function askAround(now: number): Promise<void> {
  const good = (a: unknown): a is { time: number; temps: number[] } => {
    const { time, temps } = (a ?? {}) as { time?: unknown; temps?: unknown }
    return typeof time === 'number' && Math.abs(now - time) < OLDEST && Array.isArray(temps) && temps.length === COLUMNS * ROWS && temps.every((t) => Number.isFinite(t))
  }
  try {
    const kept: unknown = JSON.parse(localStorage.getItem(KEY) ?? 'null')
    if (good(kept)) { around = kept; return }
  } catch { /* none is kept */ }
  const places = Array.from({ length: COLUMNS * ROWS }, (_, i) => ({ lat: SOUTHMOST + Math.floor(i / COLUMNS) * NORTH, lng: i % COLUMNS * EAST - 180 }))
  const query = new URLSearchParams({ latitude: places.map((p) => p.lat).join(','), longitude: places.map((p) => p.lng).join(','), current: 'temperature_2m' })
  const answer: unknown = !mayAsk('forecast', places.length) ? undefined : await fetch(`https://api.open-meteo.com/v1/forecast?${query}`, { signal: AbortSignal.timeout(8000), credentials: 'omit' }).then(async (r) => {
    if (r.status === 429) refused('forecast', await r.text())
    return r.ok ? r.json() : undefined
  }).catch(() => undefined)
  const got = { time: now, temps: Array.isArray(answer) ? (answer as { current?: { temperature_2m?: unknown } }[]).map((a) => a.current?.temperature_2m) : undefined }
  if (good(got)) {
    around = got
    try { localStorage.setItem(KEY, JSON.stringify(got)) } catch { /* it is asked for again at the next start */ }
  } else around = { time: now - OLDEST + EVERY, temps: undefined } // again in a while
}
/** That air at each of those places, from the interface, which can keep it; nothing if it can't be had. */
export async function airOfWorld(now = Date.now()): Promise<number[] | undefined> {
  if (!around || now - around.time > OLDEST) await (asking ??= askAround(now).finally(() => { asking = undefined }))
  return around?.temps
}
function airAround(temps: number[] | undefined, now: number): Air {
  if (!temps) return (_, y) => usualAir(latOf(y), now)
  return (x, y) => {
    const u = (x - Math.floor(x)) * COLUMNS, v = Math.min(ROWS - 1, Math.max(0, (latOf(y) - SOUTHMOST) / NORTH))
    const i = Math.floor(u), j = Math.min(ROWS - 2, Math.floor(v)), a = u - i, b = v - j
    const t = (m: number, n: number) => temps[n * COLUMNS + m % COLUMNS]!
    return (t(i, j) * (1 - a) + t(i + 1, j) * a) * (1 - b) + (t(i, j + 1) * (1 - a) + t(i + 1, j + 1) * a) * b
  }
}

/** NASA's: cloud is told from ground by its temperature and its brightness, as there is no cloud mask there. */
async function fromGibs(satellite: Gibs & { lng: number }, air: Air, unsure: number, wide: boolean, t: Tiles, wanted: Wanted, signal: AbortSignal, now: number): Promise<Picture | undefined> {
  const wrap = (x: number) => ((x % t.n) + t.n) % t.n
  const width = t.across * TILE, height = t.down * TILE
  // Each layer's newest is asked for once, and then all the tiles of the one time that both have
  // of the tile in the middle, or on a wide map of the one right under the satellite, which it is sure to see
  const x = wide ? satellite.lng / 360 + 0.5 : t.left + t.span / 2, y = wide ? 0.5 : t.top + t.span / 2
  const my = Math.min(t.n - 1, Math.max(0, Math.floor(y * t.n))), mx = wrap(Math.floor(x * t.n))
  // the visible picture by day, GeoColor's low cloud by night, and both around dusk
  const sun = sunOver(now, latOf(y), x * 360 - 180), night = wide || sun < 0.25 ? satellite.night : undefined
  const [infrared, visible] = await Promise.all([
    tile(satellite.infrared, 'default', t.level, my, mx, signal),
    wide || sun > -0.25 ? tile(satellite.visible, 'default', t.level, my, mx, signal).catch(() => undefined) : undefined,
  ])
  if (!infrared || !(now - infrared.time < OLDEST)) return
  const both = visible !== undefined && infrared.time - visible.time < APART
  const newest = both ? Math.min(infrared.time, visible.time) : infrared.time
  const frame = async (time: number, last = false) => {
    const at = zulu(time)
    const heat = new Uint8ClampedArray(width * height * 4), light = new Uint8ClampedArray(width * height * 4), dark = new Uint8ClampedArray(width * height * 4)
    let whole = true, some = false
    await Promise.all(Array.from({ length: t.across * t.down }, async (_, i) => {
      const x = i % t.across, y = Math.floor(i / t.across)
      if (t.y + y < 0 || t.y + y >= t.n || !wanted(x, y)) return
      const place = async (layer: string, into: Uint8ClampedArray, when = at) => {
        let got = await tile(layer, when, t.level, t.y + y, wrap(t.x + x), signal).catch((e: unknown) => { if (wide) return undefined; throw e })
        // of the world each piece that is not there yet is that of the frame before, of which nothing is seen from so far
        for (let back = 1; wide && !got && when === at && back < 3; back++) got = await tile(layer, zulu(time - back * EVERY), t.level, t.y + y, wrap(t.x + x), signal).catch(() => undefined)
        // GeoColor comes later than the others: its newest does, as fog is slow
        if (!got || Math.abs(got.time - time) > APART) return false
        lay(got.rgba, into, width, x, y)
        return true
      }
      const [seen, lit] = await Promise.all([place(satellite.infrared, heat), both && place(satellite.visible, light).catch(() => false), night && place(night, dark, 'default').catch(() => false)])
      some ||= seen
      // and one that is not to be had is another satellite's or the forecast's, and takes none of the others with it
      if (!wide && (!seen || (both && !lit && !last))) whole = false
    }))
    return whole && some ? { time, heat, light, dark } : undefined
  }
  // the newest is still being put out at times, with tiles missing: the one before it is whole
  const got = await frame(newest) ?? (wide ? undefined : await frame(newest - EVERY) ?? await frame(newest - 2 * EVERY, true))
  if (!got) return
  const scale = TILE * t.n, degrees = temperatures(got.heat, width)
  // the sun's height, for each few pixels
  const columns = width / STRIDE
  const toSun = sunAt(got.time), heights = new Float32Array(columns * height / STRIDE), days = new Float32Array(heights.length)
  for (let i = 0; i < heights.length; i++) {
    const lng = (t.x * TILE + (i % columns + 0.5) * STRIDE) / scale * 360 - 180, lat = latOf((t.y * TILE + (Math.floor(i / columns) + 0.5) * STRIDE) / scale)
    heights[i] = dot(toSun, upAt(lat, lng))
    // The picture fades out toward dusk, so that there is no line where the infrared alone takes over from it, and where the sea shines it says nothing
    days[i] = both ? smoothstep(0, 0.3, heights[i]!) * (1 - smoothstep(0.02, 0.25, glintAt(toSun, lat, lng, satellite.lng))) : 0
  }
  // Small clouds with gaps between them, less than a pixel wide, are only a little brighter than the ground about them: that is the
  // darkest of each 40 km.
  const blocks = width / BLOCK, darkest = new Float32Array(blocks * height / BLOCK).fill(255)
  const cellOf = (i: number) => Math.floor(i / width / STRIDE) * columns + Math.floor(i % width / STRIDE)
  const brightAt = (i: number) => overhead(got.light[i * 4]!, heights[cellOf(i)]!, satellite.root)
  if (both) for (let i = 0; i < width * height; i++) {
    const b = Math.floor(i / width / BLOCK) * blocks + Math.floor(i % width / BLOCK)
    if (!Number.isNaN(degrees[i]!)) darkest[b] = Math.min(darkest[b]!, brightAt(i))
  }
  // in between them from one to the next, or their edges show
  const lines = height / BLOCK
  const darkestAt = (i: number) => {
    const x = Math.min(blocks - 1, Math.max(0, (i % width + 0.5) / BLOCK - 0.5)), y = Math.min(lines - 1, Math.max(0, (Math.floor(i / width) + 0.5) / BLOCK - 0.5))
    const a = Math.floor(x), b = Math.floor(y), c = Math.min(blocks - 1, a + 1), d = Math.min(lines - 1, b + 1), u = x - a, v = y - b
    return (darkest[b * blocks + a]! * (1 - u) + darkest[b * blocks + c]! * u) * (1 - v) + (darkest[d * blocks + a]! * (1 - u) + darkest[d * blocks + c]! * u) * v
  }
  const cloud = new Float32Array(width * height), thick = new Float32Array(width * height), storm = new Float32Array(width * height)
  const cloudAt = (i: number) => {
    const d = degrees[i]!
    if (Number.isNaN(d)) return NaN
    const at = air((t.x * TILE + i % width + 0.5) / scale, (t.y * TILE + Math.floor(i / width) + 0.5) / scale)
    const height = heights[cellOf(i)]!, day = days[cellOf(i)]!, bright = brightAt(i)
    const fog = lowByNight(got.dark[i * 4]!, got.dark[i * 4 + 2]!) * (1 - smoothstep(-0.1, 0.05, height))
    storm[i] = stormOf(d, at)
    const few = day * scattered(bright - darkestAt(i), at - d)
    thick[i] = Math.max(thickOf(d, at, bright, day, unsure), fog, few)
    return Math.max(cloudOf(d, at, bright * day, unsure), fog, few)
  }
  for (let i = 0; i < cloud.length; i++) cloud[i] = cloudAt(i)
  return { time: got.time, cloud, thick, storm }
}

/** The newest time in the answer of a layer's GetCapabilities. */
export const newestOf = (capabilities: string) => Date.parse(/<Dimension[^>]*name="time"[^>]*default="([^"]+)"/.exec(capabilities)?.[1] ?? '')

/** EUMETSAT's cloud mask is white for cloud, green and blue for clear land and sea; the infrared, white for cold, only shades it. */
export function maskedCloud(mask: ArrayLike<number>, infrared: ArrayLike<number> | undefined): Float32Array {
  return Float32Array.from({ length: mask.length / 4 }, (_, i) => (mask[i * 4 + 3]! < 128 ? NaN : mask[i * 4]! < 128 ? 0 : infrared ? 0.5 + 0.5 * smoothstep(80, 200, infrared[i * 4]!) : 0.8))
}

/**
 * EUMETSAT's: its own cloud mask, which finds low cloud by night too, every 15 minutes. The time must be asked for: without
 * one the server puts tiles of different days together.
 */
async function fromEumetsat(workspace: string, t: Tiles, wanted: Wanted, signal: AbortSignal, now: number): Promise<Picture | undefined> {
  const answer = await fetch(`${EUMETSAT}/${workspace}/clm/ows?service=WMS&version=1.3.0&request=GetCapabilities`, { signal, credentials: 'omit', cache: 'no-cache' })
  const time = answer.ok ? newestOf(await answer.text()) : NaN
  if (!(now - time < OLDEST)) return
  const width = t.across * TILE, height = t.down * TILE
  const meters = (x: number) => (x / t.n - 0.5) * 2 * Math.PI * 6378137
  // tile by tile: these the server keeps, where it takes 20 seconds and more over one large picture
  const picture = async (layer: string, within: AbortSignal) => {
    const into = new Uint8ClampedArray(width * height * 4)
    const got = await Promise.all(Array.from({ length: t.across * t.down }, async (_, i) => {
      const x = i % t.across, y = Math.floor(i / t.across)
      if (t.y + y < 0 || t.y + y >= t.n || !wanted(x, y)) return undefined
      const query = new URLSearchParams({
        service: 'WMS', version: '1.3.0', request: 'GetMap', layers: `${workspace}:${layer}`, styles: '', crs: 'EPSG:3857', format: 'image/png', transparent: 'true', tiled: 'true',
        bbox: [meters(t.x + x), -meters(t.y + y + 1), meters(t.x + x + 1), -meters(t.y + y)].join(','), width: String(TILE), height: String(TILE), time: zulu(time),
      })
      try {
        const response = await fetch(`${EUMETSAT}/wms?${query}`, { signal: within, credentials: 'omit' })
        if (!response.ok) return false
        lay(await pixelsOf(await response.blob(), TILE, TILE), into, width, x, y)
        return true
      } catch {
        return false
      }
    }))
    return { into, whole: !got.includes(false), some: got.includes(true) }
  }
  // a tile without its cloud mask is the forecast's; the infrared shades all of them or none
  const [mask, infrared] = await Promise.all([picture('clm', AbortSignal.any([signal, AbortSignal.timeout(12_000)])), picture('ir108', AbortSignal.any([signal, AbortSignal.timeout(8000)]))])
  if (!mask.some) return
  const cloud = maskedCloud(mask.into, infrared.whole ? infrared.into : undefined)
  // the mask doesn't tell a veil from the rest: of what is cold some is taken for one
  return { time, cloud, thick: infrared.whole ? cloud.map((c, i) => c * (1 - 0.4 * smoothstep(120, 200, infrared.into[i * 4]!))) : cloud,
    // as white as this is what Himawari has under -60 °C, where both see the same clouds
    storm: cloud.map((c, i) => (infrared.whole && c > 0 ? smoothstep(236, 248, infrared.into[i * 4]!) : 0)) }
}

/** The pictures of the satellites as one: each place from the one that sees it best, of those that answered; `sure`: how much they have to say there. */
function together(pictures: { index: number; cloud: Float32Array; thick: Float32Array; storm: Float32Array }[], t: Tiles) {
  const width = t.across * TILE, scale = TILE * t.n, rad = Math.PI / 180
  const across = pictures.map(({ index }) => Float32Array.from({ length: width }, (_, i) => Math.cos(((t.x * TILE + i + 0.5) / scale * 360 - 180 - satellites[index]!.lng) * rad)))
  const cloud = new Float32Array(pictures[0]!.cloud.length).fill(NaN), thick = new Float32Array(cloud.length), storm = new Float32Array(cloud.length), sure = new Float32Array(cloud.length)
  const sights = new Float32Array(pictures.length)
  for (let j = 0; j < t.down * TILE; j++) {
    const up = Math.cos(latOf((t.y * TILE + j + 0.5) / scale) * rad)
    for (let i = 0; i < width; i++) {
      const k = j * width + i
      let best = 0, most = 0
      for (let p = 0; p < pictures.length; p++) {
        const height = up * across[p]![i]!, counts = Number.isNaN(pictures[p]!.cloud[k]) ? 0 : countsAt(satellites[pictures[p]!.index]!, height)
        best = Math.max(best, sights[p] = height * counts)
        most = Math.max(most, counts)
      }
      if (best <= 0) continue
      sure[k] = most
      let sum = 0, deep = 0, wild = 0, weight = 0
      for (let p = 0; p < pictures.length; p++) {
        const share = sights[p]! - best + SEAM, c = pictures[p]!.cloud[k]!
        if (share <= 0 || sights[p]! <= 0) continue
        sum += share * c
        deep += share * pictures[p]!.thick[k]!
        wild += share * pictures[p]!.storm[k]!
        weight += share
      }
      if (weight > 0) { cloud[k] = sum / weight; thick[k] = deep / weight; storm[k] = wild / weight }
    }
  }
  return { cloud, thick, storm, sure }
}

/**
 * The newest frame over a grid, or nothing where there is none: the forecast's clouds are drawn then.
 * Without the forecast's `rows`, or `world` where it is of all satellites, the ground is taken to be as warm as is usual there.
 */
export async function loadSatellite(grid: Grid, rows: Reading[] | undefined, signal: AbortSignal, now = Date.now(), world?: number[]): Promise<Satellite | undefined> {
  const t = tilesOf(grid), wide = isWide(grid), width = t.across * TILE, height = t.down * TILE, scale = TILE * t.n
  const middle = grid.points[Math.floor(grid.points.length / 2)]!, one = wide ? undefined : satelliteFor(middle.lat, middle.lng)
  if (!wide && !one) return
  const air: Air = wide ? airAround(world, now) : (x, y) => (!rows ? usualAir(latOf(y), now) : airAt(rows, grid.size, (x - grid.left) / grid.step, (y - grid.top) / grid.step))
  // each satellite is asked for the tiles that have a place in them that it shows
  const shares = (x: number, y: number) => sharesOf(latOf(y), x * 360 - 180)
  const parts = Array.from({ length: 5 }, (_, i) => i / 4)
  const load = async (satellite: (typeof satellites)[number], index: number) => {
    if (one && satellite !== one) return
    const wanted: Wanted = (x, y) => !wide || parts.some((a) => parts.some((b) => shares((t.x + x + a) / t.n, (t.y + y + b) / t.n)[index]! > 0))
    if (!Array.from({ length: t.across * t.down }, (_, i) => wanted(i % t.across, Math.floor(i / t.across))).includes(true)) return
    const picture = 'workspace' in satellite ? await fromEumetsat(satellite.workspace, t, wanted, signal, now) : await fromGibs(satellite, air, wide || !rows ? 12 : 0, wide, t, wanted, signal, now)
    return picture && { ...picture, satellite, index }
  }
  const loaded = await Promise.all(satellites.map((s, i) => load(s, i).catch(() => undefined)))
  const pictures = loaded.filter((p) => p !== undefined)
  if (!pictures.length) return
  const { cloud, thick, storm, sure } = together(pictures, t)
  // the picture without what the tiles have around it
  const size = Math.min(1024, Math.max(32, Math.ceil(t.span * scale))), pixels = new Uint8Array(size * size * 4)
  for (let j = 0; j < size; j++) for (let i = 0; i < size; i++) {
    const x = (t.left + (i + 0.5) / size * t.span) * scale - t.x * TILE - 0.5, y = (t.top + (j + 0.5) / size * t.span) * scale - t.y * TILE - 0.5
    const x0 = Math.floor(x), y0 = Math.floor(y)
    let sum = 0, deep = 0, wild = 0, seen = 0, counts = 0
    for (const [m, n, w] of [[x0, y0, (x0 + 1 - x) * (y0 + 1 - y)], [x0 + 1, y0, (x - x0) * (y0 + 1 - y)], [x0, y0 + 1, (x0 + 1 - x) * (y - y0)], [x0 + 1, y0 + 1, (x - x0) * (y - y0)]] as const) {
      const k = Math.min(height - 1, Math.max(0, n)) * width + Math.min(width - 1, Math.max(0, m))
      if (Number.isNaN(cloud[k])) continue
      sum += cloud[k]! * w
      deep += thick[k]! * w
      wild += storm[k]! * w
      seen += w
      counts += sure[k]! * w
    }
    pixels[(j * size + i) * 4] = seen > 0 ? Math.round(255 * sum / seen) : 0
    pixels[(j * size + i) * 4 + 2] = seen > 0 ? Math.round(255 * deep / seen) : 0
    pixels[(j * size + i) * 4 + 3] = seen > 0 ? Math.round(255 * wild / seen) : 0
    // toward the poles, and where a picture ends, it goes over into the forecast
    pixels[(j * size + i) * 4 + 1] = Math.round(255 * counts)
  }
  const frames = pictures.map((p) => ({ name: p.satellite.name, source: 'workspace' in p.satellite ? 'EUMETSAT' : 'NASA GIBS', utc: zulu(p.time).slice(11, 16) }))
  // the two Meteosats have one name, and mostly one time
  return { frames: frames.filter((f, i) => frames.findIndex((g) => g.name === f.name && g.utc === f.utc) === i), level: t.level, left: t.left, top: t.top, span: t.span, size, pixels }
}
