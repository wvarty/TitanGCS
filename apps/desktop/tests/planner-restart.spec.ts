/** Every control of CONFIG's TitanGCS page is changed, and is as it was left when the app starts again. */
import { join } from 'node:path'
import type { Page } from '@playwright/test'
import { expect, go, shot, test } from './app.ts'

test.use({ query: 'fake=1' })
test.setTimeout(120_000)
const open = async (page: Page) => {
  await go(page, 'SETTINGS')
  await expect(page.getByRole('heading', { name: 'TitanGCS Settings', level: 1 })).toBeVisible()
}
/** What each control says, by its name. */
const all = (page: Page) => page.locator('.planner').evaluate((root) => Object.fromEntries([...root.querySelectorAll<HTMLElement>('input, [role=combobox], [role=checkbox]')].map((el) => {
  const name = el.getAttribute('aria-label') ?? (el as HTMLInputElement).labels?.[0]?.textContent ?? el.textContent ?? ''
  const { type, checked, value } = el as HTMLInputElement
  return [`${type === 'radio' ? 'radio ' : ''}${name.trim()}`, type === 'checkbox' || type === 'radio' ? checked : el.getAttribute('role') === 'combobox' && el.tagName !== 'INPUT' ? el.textContent : value]
})))
/**
 * Not kept by intent, or with a test of its own: planner.spec (the profile and the password), languages, and the
 * themes (shell.spec, and the theme's own tests), of which one with its own colors takes Light or dark away.
 * Interface as Touch is another frame, which apps/web/tests/touch.spec.ts has.
 */
const apart = [/^Profile$/, /^Language$/, /^Theme$/, /^Interface$/, /^Password protect/, /^radio /, /^Voice$/, / file$/, /^Enable speech$/]

test('each setting is kept and takes effect', async ({ started, relaunch }) => {
  // some forty settings, each a press or two in a window that is slow to answer while it is not shown
  test.setTimeout(420_000)
  let { page } = started
  await open(page)
  // the callouts are there once speech is on
  await page.getByRole('checkbox', { name: 'Enable speech' }).click()
  const before = await all(page)
  for (const [name, was] of Object.entries(before)) {
    if (apart.some((a) => a.test(name))) continue
    if (typeof was === 'boolean') {
      await page.locator('.planner').getByRole('checkbox', { name, exact: true }).click()
      const asks = page.getByRole('dialog').getByRole('textbox')
      // what it is to say, with the number to say it at, as they are: each is asked a moment after the one before was answered
      const said = /^(Waypoint|Mode|Battery warning|Altitude warning|Arm and disarm|Low speed|Time interval|Traffic)$/.test(name)
      for (let i = 0; said && i < 4 && (await asks.waitFor({ timeout: 1500 }).then(() => true, () => false)); i++) {
        await asks.press('Enter')
        await page.waitForTimeout(80)
      }
    } else if (name === 'GCS ID') {
      const field = page.locator('.planner').getByRole('spinbutton', { name }).or(page.locator('.planner').getByRole('textbox', { name }))
      await field.fill('250')
      await field.press('Tab')
    } else {
      await page.getByRole('combobox', { name, exact: true }).click()
      await page.getByRole('option', { selected: false }).last().click()
    }
  }
  const left = await all(page)
  for (const [name, was] of Object.entries(before)) if (!apart.some((a) => a.test(name))) expect(left[name], name).not.toEqual(was)
  expect(Object.keys(before).length).toBeGreaterThan(33)
  await shot(page, 'planner-all-changed')
  await page.waitForTimeout(500)
  ;({ page } = await relaunch())
  await page.getByRole('main', { name: 'FLY' }).waitFor()
  // what the link host is told, before anything is pressed
  const told = () => page.evaluate(() => Object.assign({}, ...(globalThis as unknown as { fakeSent: [string, object][] }).fakeSent.filter(([c]) => c === 'host.configure').map(([, p]) => p)) as object)
  await expect.poll(told).toEqual({ gcsSysid: 250, logDir: join(started.userData, 'TitanGCS', 'logs'), rates: { attitude: 100, position: 100, status: 50, rc: 50, sensors: 100 }, connectTimeout: 30, autoParamCommit: true, severity: 7, noRcReceiver: true })
  const last = (name: string) => page.evaluate((n) => Object.assign({}, ...(globalThis as unknown as { fakeSent: [string, object][] }).fakeSent.filter(([c]) => c === n).map(([, p]) => p)) as Record<string, unknown>, name)
  const speech = await last('speech.configure')
  expect(Object.entries(speech).filter(([k, v]) => k.endsWith('enabled') && v !== true)).toEqual([])
  expect(speech).toMatchObject({ speechenable: true, speech_armed_only: true })
  await open(page)
  // the system's voices are listed a moment after the page opens
  await expect.poll(() => all(page)).toEqual(left)
  await expect(page.locator('html')).toHaveAttribute('data-theme', await page.evaluate(() => matchMedia('(prefers-color-scheme: light)').matches ? 'light' : 'dark'))

  // the units, the question before a mode, and the two clicks on the map that are off now
  await go(page, 'FLY')
  const dashboard = page.getByRole('tabpanel', { name: 'Dashboard' })
  await expect(dashboard.getByText('kn', { exact: true }).first()).toBeVisible()
  await expect(dashboard.getByText('ft', { exact: true }).first()).toBeVisible()
  await page.getByRole('button', { name: /^Flight mode: / }).click()
  await page.getByRole('option', { name: 'Loiter' }).or(page.getByRole('menuitem', { name: 'Loiter' })).or(page.getByRole('menuitemradio', { name: 'Loiter' })).first().click()
  const ask = page.getByRole('dialog').or(page.getByRole('alertdialog'))
  await expect(ask).toContainText('Change the mode to Loiter?')
  await page.keyboard.press('Escape')
  await page.getByRole('application', { name: 'Map', exact: true }).dblclick({ position: { x: 200, y: 200 } })
  await page.locator('.wpm').first().click({ force: true })
  await page.waitForTimeout(400)
  await expect(ask).toHaveCount(0)
  // the HUD has no shape of its own: the bar under it makes it flatter
  const hud = async () => (await page.locator('.hud canvas').first().boundingBox())!
  const was = await hud(), [x, y] = [was.x + was.width / 2, was.y + was.height + 2]
  await page.mouse.move(x, y)
  await page.mouse.down()
  await page.mouse.move(x, y - 40, { steps: 5 })
  await page.mouse.up()
  await expect.poll(async () => was.height - (await hud()).height).toBeGreaterThan(25)

  // a USB connection: the board restarts first, its parameters come later, and its mission is not read, which is off now
  await page.getByRole('button', { name: 'Connection: Quadrotor' }).click()
  await page.getByRole('button', { name: 'Connect to SiK radio' }).click()
  await expect.poll(() => last('link.connect'), { timeout: 8000 }).toMatchObject({ transport: { kind: 'serial', reset: true }, getParams: false })
  const missions = () => page.evaluate(() => (globalThis as unknown as { fakeSent: [string, { type: number }][] }).fakeSent.filter(([c, p]) => c === 'mission.read' && p.type === 0).length)
  await expect.poll(() => last('params.refresh'), { timeout: 10_000 }).toHaveProperty('vehicle')
  await page.waitForTimeout(3000)
  expect(await missions()).toBe(0)
})
