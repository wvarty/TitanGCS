import type { Page } from '@playwright/test'
import { expect, framesPerSecond, go, shot, test } from './app.ts'

test.use({ query: 'fake=1' })
const zoom = async (page: Page, by: number, times: number) => {
  for (let i = 0; i < times; i++) { await page.mouse.wheel(0, by); await page.waitForTimeout(50) }
  await page.waitForTimeout(2000)
}

// each view is waited for, and without a graphics card each turn of the wheel is
test.setTimeout(180_000)
test('weather fields on the map survive the tilt and stop when disabled', async ({ started: { page } }) => {
  let offline = false, asked = 0
  const errors: string[] = []
  page.on('pageerror', error => errors.push(error.message))
  page.on('console', msg => { if (/INVALID_OPERATION|shader error/i.test(msg.text())) errors.push(msg.text()) })
  await page.context().route('https://api.open-meteo.com/**', async route => {
    if (offline) return route.abort()
    asked++
    const count = new URL(route.request().url()).searchParams.get('latitude')!.split(',').length
    const time = Math.floor(Date.now() / 1000)
    const rows = Array.from({ length: count }, (_, i) => ({ current: {
      time, interval: 900, wind_speed_10m: 3 + i % 12, wind_direction_10m: (140 + i * 14) % 360,
      cloud_cover: 30 + i % 6 * 9, rain: i % 3 * .3, temperature_2m: 5 + i % 4 * 8,
    } }))
    await route.fulfill({ json: rows, headers: { 'access-control-allow-origin': '*' } })
  })
  // a pixel of cloud at -16 °C, wherever there is a satellite
  await page.context().route('https://gibs.earthdata.nasa.gov/**', route => offline ? route.abort() : route.fulfill({
    contentType: 'image/png', body: Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAIAAACQd1PeAAAADElEQVR4nGPYv38/AAR+Aj7seFJRAAAAAElFTkSuQmCC', 'base64'),
    headers: { 'access-control-allow-origin': '*', 'access-control-expose-headers': 'layer-time-actual', 'layer-time-actual': new Date(Math.floor(Date.now() / 600_000 - 4) * 600_000).toISOString().replace('.000Z', 'Z') },
  }))
  await page.context().route('https://view.eumetsat.int/**', route => route.abort())
  // heavy rain, wherever there is a radar, and that is everywhere
  let radar = 0
  await page.context().route('https://api.rainviewer.com/**', route => offline ? route.abort() : route.fulfill({
    json: { host: 'https://tilecache.rainviewer.com', radar: { past: [{ time: Math.floor(Date.now() / 600_000) * 600, path: '/v2/radar/abc' }] } }, headers: { 'access-control-allow-origin': '*' },
  }))
  await page.context().route('https://tilecache.rainviewer.com/**', route => {
    if (offline) return route.abort()
    radar++
    const body = route.request().url().includes('/coverage/') ? 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR4nGP4//8/AwAI/AL+p5qgoAAAAABJRU5ErkJggg==' : 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR4nGP4/47hPwAHygLtsx9GygAAAABJRU5ErkJggg=='
    return route.fulfill({ contentType: 'image/png', body: Buffer.from(body, 'base64'), headers: { 'access-control-allow-origin': '*' } })
  })
  // 10 m/s to the southeast all over the world, at any height: a grid of 10 degrees, packed simply with no bits a value
  let winds = 0
  const message = (value: number) => {
    const b = Buffer.alloc(16 + 72 + 21 + 6 + 5 + 4), section = (at: number, length: number, n: number) => { b.writeUInt32BE(length, at); b[at + 4] = n }
    b.write('GRIB'); b[7] = 2; b.writeUInt32BE(b.length, 12)
    section(16, 72, 3); b.writeUInt32BE(36, 46); b.writeUInt32BE(19, 50); b.writeUInt32BE(90e6, 62); b.writeUInt32BE(10e6, 79); b.writeUInt32BE(10e6, 83)
    section(88, 21, 5); b.writeUInt32BE(36 * 19, 93); b.writeFloatBE(value, 99)
    section(109, 6, 6); b[114] = 255
    section(115, 5, 7); b.write('7777', 120)
    return b
  }
  const both = Buffer.concat([message(7), message(-7)]), levels = ['10 m above ground', '100 m above ground', '950 mb', '925 mb', '850 mb', '700 mb', '500 mb', '300 mb', '200 mb']
  await page.context().route('https://noaa-gfs-bdp-pds.s3.amazonaws.com/**', route => {
    if (offline) return route.abort()
    winds++
    const headers = { 'access-control-allow-origin': '*', 'access-control-allow-headers': '*' }
    const at = (i: number) => i * both.length / 2, high = at(2 * levels.length)
    // how high the clouds are, the ground, and how much cloud there is
    const others = [1500, 0, 50], from = Number(/\d+/.exec(route.request().headers()['range'] ?? '')?.[0])
    if (!route.request().url().endsWith('.idx')) return route.fulfill({ status: 206, body: from >= high ? message(others[(from - high) / 124]!) : both, headers })
    return route.fulfill({ body: levels.flatMap((l, i) => [`${2 * i + 1}:${at(2 * i)}:d=1:UGRD:${l}:x:`, `${2 * i + 2}:${at(2 * i + 1)}:d=1:VGRD:${l}:x:`]).join('\n') + `\n97:${high}:d=1:HGT:cloud ceiling:x:\n98:${high + 124}:d=1:HGT:surface:x:\n99:${high + 248}:d=1:TCDC:entire atmosphere:x:\n100:${high + 372}:d=1:HGT:x:x:\n`, headers })
  })
  const toggle = async (...kinds: string[]) => {
    await page.getByRole('button', { name: 'Map settings' }).click()
    for (const kind of kinds) await page.getByRole('dialog', { name: 'Map settings' }).getByText(kind, { exact: true }).click()
    await page.keyboard.press('Escape')
  }
  const clouds = async (kind: string) => {
    await page.getByRole('dialog', { name: 'Map settings' }).getByRole('combobox', { name: 'Clouds' }).click()
    await page.getByRole('option', { name: kind, exact: true }).click()
  }
  // what the weather on the map is from; of it only the height of the wind is written there, in the wind's dial
  const map = page.getByRole('application', { name: 'Map', exact: true }).locator('[data-weather]')
  const all = 'wind forecast satellites radar'
  await expect(map).toHaveCount(0)
  const height = page.locator('.fly-wind-height')
  await expect(height).toHaveCount(0)
  await toggle('Wind', 'Rain')
  await page.getByRole('button', { name: 'Map settings' }).click()
  await expect(page.getByRole('combobox', { name: 'Clouds' })).toHaveText('Decorative')
  await clouds('Realtime')
  await page.keyboard.press('Escape')
  await expect(map).toHaveAttribute('data-weather', all)
  // the vehicle is up
  await expect(height).toHaveText('100 m')
  // the dial has the map's wind in place of the vehicle's, and a press shows the next unit
  const dial = page.getByRole('button', { name: /^Wind .* degrees$/ })
  await expect(dial).toHaveAccessibleName('Wind 9.9 m/s from 315 degrees')
  await dial.click()
  await expect(dial).toHaveAccessibleName('Wind 36 km/h from 315 degrees')
  await expect(dial).not.toBeFocused()
  console.log('2D page frames/s', await framesPerSecond(page))
  await shot(page, 'weather-flat')
  // zooming asks for a few areas once, takes nothing away meanwhile, and on the way back asks for nothing
  const box = (await page.getByRole('application', { name: 'Map', exact: true }).boundingBox())!
  await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2)
  await page.evaluate(() => {
    const w = window as unknown as { gone: string[] }
    w.gone = []
    const map = document.querySelector<HTMLElement>('[data-weather]')!
    new MutationObserver(() => { const has = map.dataset['weather'] ?? 'nothing'
      if (has !== 'wind forecast satellites radar') w.gone.push(has) }).observe(map, { attributes: true, attributeFilter: ['data-weather'] })
  })
  asked = 0
  await zoom(page, 480, 26)
  await shot(page, 'weather-wide')
  await expect(height).toHaveText('12000 m')
  expect(asked).toBeLessThanOrEqual(8)
  const out = asked
  await zoom(page, -480, 26)
  expect(asked - out).toBeLessThanOrEqual(2)
  expect(await page.evaluate(() => (window as unknown as { gone: string[] }).gone)).toEqual([])
  console.log('asked on the way out and back', out, asked - out)
  const tilt = page.getByRole('radio', { name: '3D', exact: true })
  await tilt.click()
  await expect(tilt).toBeChecked()
  await expect(map).toHaveAttribute('data-weather', all)
  await page.waitForTimeout(1800)
  await shot(page, 'weather-tilted')
  await page.getByRole('radio', { name: 'Chase', exact: true }).click()
  await page.waitForTimeout(1800)
  await shot(page, 'weather-sky')
  console.log('3D page frames/s', await framesPerSecond(page))
  // PLAN has the weather too, but never its clouds
  const plan = page.getByRole('application', { name: 'Plan map' }).locator('[data-weather]')
  await go(page, 'PLAN')
  await expect(plan).toHaveAttribute('data-weather', all.replace(' satellites', ''))
  // FLY's goes on behind it: made again, its clouds and wind would come in anew as FLY is back
  await expect(page.locator('main[aria-label="FLY"] [data-weather]')).toHaveAttribute('data-weather', all)
  await go(page, 'FLY')
  await page.getByRole('button', { name: 'Map settings' }).click()
  const settings = page.getByRole('dialog', { name: 'Map settings' })
  await settings.getByText('Rain', { exact: true }).click()
  await expect(map).toHaveAttribute('data-weather', 'wind forecast satellites')
  await clouds('Decorative')
  await expect(map).toHaveAttribute('data-weather', 'wind')
  await page.keyboard.press('Escape')
  await page.waitForTimeout(1000)
  await shot(page, 'weather-decorative-sky')
  await page.getByRole('button', { name: 'Map settings' }).click()
  await clouds('Off')
  // the sun over the tilted map: each time of day draws, and only Custom has an hour
  const time = settings.getByRole('combobox', { name: 'Time of day' }), hour = settings.getByRole('slider', { name: 'Hour of the day' }), haze = settings.getByRole('spinbutton', { name: 'Haze amount' }), fog = settings.getByRole('combobox', { name: 'Fog / haze' })
  await expect(time).toHaveText('Off')
  await expect(haze).toHaveValue('10')
  await haze.fill('80')
  await haze.press('Enter')
  // the weather's has no amount to set
  for (const kind of ['Realtime', 'Decorative']) {
    await fog.click()
    await page.getByRole('option', { name: kind, exact: true }).click()
    await expect(fog).toHaveText(kind)
    await expect(haze).toHaveCount(kind === 'Decorative' ? 1 : 0)
  }
  // the haze that was set stays with each
  for (const kind of ['Day', 'Golden hour', 'Night', 'Realtime', 'Off', 'Custom']) {
    await time.click()
    await page.getByRole('option', { name: kind, exact: true }).click()
    await expect(time).toHaveText(kind)
    await expect(hour).toHaveCount(kind === 'Custom' ? 1 : 0)
    await expect(haze).toHaveValue('80')
    await page.waitForTimeout(400)
  }
  await hour.fill('23')
  await expect(settings.getByText('23:00', { exact: true })).toBeVisible()
  await shot(page, 'weather-settings')
  await page.keyboard.press('Escape')
  await page.waitForTimeout(1000)
  await shot(page, 'weather-clear-sky')
  await go(page, 'PLAN')
  await expect(plan).toHaveAttribute('data-weather', 'wind')
  await shot(page, 'weather-plan')
  await go(page, 'FLY')
  await toggle('Wind')
  await expect(map).toHaveCount(0)
  await expect(height).toHaveCount(0)
  await expect(dial).toHaveAccessibleName('Wind 22 km/h from 48 degrees')
  offline = true
  await toggle('Wind')
  // what was fetched is kept, also with the overlay turned off and on
  await expect(map).toHaveAttribute('data-weather', 'wind')
  // Limited has them too, the wind on a sheet over its map in place of a layer in it
  await toggle('Rain')
  await expect(map).toHaveAttribute('data-weather', 'wind forecast radar')
  await page.getByRole('button', { name: 'Map settings' }).click()
  for (const [quality, sheets] of [['Limited', 1], ['Full', 0]] as const) {
    await settings.getByRole('combobox', { name: 'Quality' }).click()
    await page.getByRole('option', { name: quality, exact: true }).click()
    await expect(page.locator('.screen:not(.away) [data-part="wind"]')).toHaveCount(sheets)
    await expect(map).toHaveAttribute('data-weather', 'wind forecast radar')
    await page.waitForTimeout(1000)
    await shot(page, `weather-${quality.toLowerCase()}`)
  }
  // an index and a piece for each height, once, and for the clouds, their height and the ground
  expect(winds).toBeLessThanOrEqual(24)
  // the service allows 100 a minute
  expect(radar).toBeLessThan(100)
  expect(errors).toEqual([])
})
