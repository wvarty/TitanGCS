import type { StorageKind } from '@tgcs/core/api/services.ts'
import { existsSync, readdirSync } from 'node:fs'
import { rename } from 'node:fs/promises'
import { join } from 'node:path'
import { expect, it } from 'vitest'
import { walk } from '../src/files.ts'
import { GOING, Storage } from '../src/storage.ts'
import { hostWith, noFetch, put, tempDir } from './helpers.ts'

const dataflash = '\xa3\x95'.padEnd(100, 'x')
/** What each kind is, and what is beside it and stays. */
const cases: Record<StorageKind, { gone: [string, string][]; stays: [string, string][] }> = {
  terrain: { gone: [['srtm/N45E007.hgt', 'x'], ['srtm/S33W071.hgt', 'x']], stays: [['srtm/mine.tif', 'x'], ['srtm/dted/n45.dt2', 'x'], ['srtm/SRTM1', 'x']] },
  tiles: { gone: [['tiles/OpenStreetMap/3/2/1.jpg', 'x'], ['tiles/Custom/18/7/9.png', 'x']], stays: [['tiles/notes.txt', 'x'], ['tiles/OpenStreetMap/about.jpg', 'x'], ['offlinemaps.json', '[]']] },
  logs: {
    gone: [['logs/a.tlog', 'x'], ['logs/a.rlog', 'x'], ['logs/a.tlog.jpg', 'x'], ['logs/QUADROTOR/1/7.bin', dataflash], ['logs/old.log', 'FMT, 128, 89'], ['logs/px4.ulg', 'ULog']],
    stays: [['logs/firmware.bin', 'not a log'], ['logs/install.log', 'not a log'], ['logs/photo.jpg', 'x'], ['logs/empty.bin', '']],
  },
  recordings: { gone: [['logs/2026-12-30 06-40-58.mp4', 'x'], ['logs/2026-12-30 06-40-58 2.png', 'x']], stays: [['logs/holiday.mp4', 'x'], ['logs/trip/2026-12-30 06-40-58.mp4', 'x'], ['logs/2026-12-30 06-40-58.txt', 'x']] },
  sitl: { gone: [['sitl/plane/logs/00000001.BIN', 'x'], ['sitl/quad2/logs/00000001.BIN', 'x']], stays: [['sitl/plane/eeprom.bin', 'x'], ['sitl/plane/logs/LASTLOG.TXT', 'x'], ['sitl/ArduPlane.exe', 'x']] },
}
const make = (dir: string, files: [string, string][]) => files.map(([name, text]) => put(join(dir, name), Buffer.from(text, 'latin1')))

it.each(Object.keys(cases) as StorageKind[])('%s: deletes the app\'s own files, and nothing else', async (kind) => {
  const { client, dataDir } = hostWith(noFetch)
  const others = Object.entries(cases).flatMap(([k, c]) => (k === kind ? [] : make(dataDir, c.gone)))
  const gone = make(dataDir, cases[kind].gone), stays = [...others, ...make(dataDir, cases[kind].stays)]
  const bytes = cases[kind].gone.reduce((n, [, text]) => n + text.length, 0)
  expect(await client.call('storage.size', { kind })).toEqual({ bytes })
  expect(await client.call('storage.clear', { kind, keep: [] })).toEqual({ freed: bytes, left: 0 })
  expect(await client.call('storage.size', { kind })).toEqual({ bytes: 0 })
  expect(gone.filter((f) => existsSync(f))).toEqual([])
  expect(stays.filter((f) => !existsSync(f))).toEqual([])
  if (kind === 'tiles') expect(existsSync(join(dataDir, 'tiles/Custom'))).toBe(false)
})
it('has the map’s tiles gone at once, a zoom’s folder at a time, and deletes them afterwards: one by one a few gigabytes took minutes', async () => {
  const dataDir = tempDir(), none = new AbortController().signal, tiles: [string, string][] = [['tiles/Sat/3/2/1.jpg', 'abc'], ['tiles/Sat/3/2/2.jpg', 'de'], ['tiles/Sat/14/9/9.png', 'f'], ['tiles/Other/7/1/1.jpg', 'gh']]
  // what an app that was closed while it deleted left
  const old = put(join(dataDir, GOING, '1', '5', '5.jpg'), Buffer.from('x'))
  const moves: string[] = [], storage = new Storage({ dataDir, logDir: join(dataDir, 'logs'), busy: () => [] })
  await storage.emptied
  expect(existsSync(old)).toBe(false)
  const made = make(dataDir, tiles), stays = make(dataDir, [['tiles/Sat/about.jpg', 'x'], ['tiles/notes.txt', 'x']])
  // not measured before: it is, once
  expect(await storage.clear('tiles', [], none, () => undefined)).toEqual({ freed: 8, left: 0 })
  expect([...made, join(dataDir, 'tiles/Sat/3'), join(dataDir, 'tiles/Other')].filter((f) => existsSync(f))).toEqual([])
  expect(stays.filter((f) => !existsSync(f))).toEqual([])
  await storage.emptied
  expect(existsSync(join(dataDir, GOING))).toBe(false)
  // where none can be moved, the tiles go one by one
  const stuck = new Storage({ dataDir, logDir: join(dataDir, 'logs'), busy: () => [], move: (from) => { moves.push(from); return Promise.reject(new Error('EPERM')) } })
  const again = make(dataDir, tiles)
  expect(await stuck.size('tiles', none)).toEqual({ bytes: 8 })
  expect(await stuck.clear('tiles', [], none, () => undefined)).toEqual({ freed: 8, left: 0 })
  expect(moves.map((f) => f.slice(dataDir.length + 1).replaceAll('\\', '/')).sort()).toEqual(['tiles/Other/7', 'tiles/Other/7/1', 'tiles/Sat/14', 'tiles/Sat/14/9', 'tiles/Sat/3', 'tiles/Sat/3/2'])
  expect(again.filter((f) => existsSync(f))).toEqual([])
  expect(stays.filter((f) => !existsSync(f))).toEqual([])
})
/** Some maps with some zooms each, as a cache has them */
const cache = (dir: string) => make(dir, Array.from({ length: 300 }, (_, i) => [`tiles/Map${i % 5}/${i % 6 + 3}/${i % 4}/${i}.jpg`, 'x']))
const aside = (dir: string) => readdirSync(join(dir, GOING), { recursive: true, encoding: 'utf8' }).filter((f) => f.endsWith('.jpg')).length
it('starts to delete the tiles once it has answered: the answer, and a Cancel, waited for the last of them', async () => {
  const dataDir = tempDir(), storage = new Storage({ dataDir, logDir: join(dataDir, 'logs'), busy: () => [] })
  cache(dataDir)
  expect(await storage.clear('tiles', [], new AbortController().signal, () => undefined)).toEqual({ freed: 300, left: 0 })
  expect(aside(dataDir)).toBe(300)
  await storage.emptied
  expect(existsSync(join(dataDir, GOING))).toBe(false)
})
it('moves the other rows of a zoom that has a file in use', async () => {
  const dataDir = tempDir(), one = join('tiles', 'Map0', '3')
  const storage = new Storage({ dataDir, logDir: join(dataDir, 'logs'), busy: () => [], move: (from, to) => (from.endsWith(one) || from.endsWith(join(one, '0')) ? Promise.reject(new Error('EPERM')) : rename(from, to)) })
  const made = cache(dataDir), stuck = made.filter((f) => f.includes(join(one, '0'))).length
  expect(await storage.clear('tiles', [], new AbortController().signal, () => undefined)).toEqual({ freed: 300, left: 0 })
  expect([stuck > 0, aside(dataDir)]).toEqual([true, 300 - stuck])
  expect(made.filter((f) => existsSync(f))).toEqual([])
  await storage.emptied
})
it('a Cancel is heard while a folder is looked through: of many logs all were opened first', async () => {
  const dataDir = tempDir(), stop = new AbortController(), seen: string[] = []
  make(dataDir, Array.from({ length: 20 }, (_, i) => [`logs/${i}/a.bin`, dataflash]))
  for await (const path of walk(join(dataDir, 'logs'), stop.signal)) if (seen.push(path) === 3) stop.abort()
  expect(seen).toHaveLength(3)
})
it('stops at a Cancel, and still deletes what it had put aside', async () => {
  const dataDir = tempDir(), stop = new AbortController()
  let moves = 0
  const storage = new Storage({ dataDir, logDir: join(dataDir, 'logs'), busy: () => [], move: async (from, to) => { await rename(from, to); if (++moves === 3) stop.abort() } })
  const made = cache(dataDir)
  await expect(storage.clear('tiles', [], stop.signal, () => undefined)).rejects.toThrow()
  expect(moves).toBe(3)
  expect(made.some((f) => existsSync(f))).toBe(true)
  await storage.emptied
  expect(existsSync(join(dataDir, GOING))).toBe(false)
})
it('leaves what is being written: the log of a link, with its .rlog, and a recording', async () => {
  const { client, dataDir } = hostWith(noFetch), [tlog, rlog, old] = make(dataDir, [['logs/now.tlog', 'x'], ['logs/now.rlog', 'x'], ['logs/old.tlog', 'x']])
  expect(await client.call('storage.clear', { kind: 'logs', keep: [tlog!] })).toEqual({ freed: 1, left: 2 })
  expect([tlog, rlog, old].map((f) => existsSync(f!))).toEqual([true, true, false])
  const { id, path } = await client.call('video.create', { extension: 'mp4' })
  expect(await client.call('storage.clear', { kind: 'recordings', keep: [] })).toEqual({ freed: 0, left: 1 })
  expect(existsSync(path)).toBe(true)
  await client.call('video.close', { id, keep: true })
})
