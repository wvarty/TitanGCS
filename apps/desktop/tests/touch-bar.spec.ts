/** The Touch Bar of a MacBook Pro: what Electron is given for it, and what a touch does. The bar itself is not looked at. */
import type { ElectronApplication, Page } from '@playwright/test'
import { expect, go, test } from './app.ts'

test.skip(process.platform !== 'darwin', 'macOS alone has one')

// Electron's own names inside a TouchBar: what the system's touches call
interface Item { type: string; label?: string; accessibilityLabel?: string; backgroundColor?: string; enabled?: boolean; selectedIndex?: number; segments?: { label: string }[]; onInteraction?(details: object): void }
type Main = typeof globalThis & { bar?: { orderedItems: Item[] } }

/** Keeps each bar the window is given from now on. */
const follow = (app: ElectronApplication) => app.evaluate(({ BrowserWindow }) => {
  const win = BrowserWindow.getAllWindows()[0]!, set = win.setTouchBar.bind(win)
  win.setTouchBar = (bar) => {
    ;(globalThis as Main).bar = bar as unknown as { orderedItems: Item[] }
    set(bar)
  }
})
/** Its items without the blanks that make them wide: a segment that is on in brackets, a button with its color, one that is off in parentheses. */
const shown = (app: ElectronApplication) => app.evaluate(() => {
  const bare = (s = '') => s.replace(/[\u2005\u2060\u2800]/g, '')
  return (globalThis as Main).bar?.orderedItems.filter((i) => i.type !== 'spacer').map((i) => {
    if (i.segments) return i.segments.map((s, n) => (n === i.selectedIndex ? `[${bare(s.label)}]` : bare(s.label))).join(' ')
    const text = bare(i.label) || i.accessibilityLabel!
    return `${i.enabled === false ? `(${text})` : text}${i.backgroundColor ? ` ${i.backgroundColor}` : ''}`
  })
})
/** Touches an item, by its place. */
const touch = (app: ElectronApplication, at: number, segment?: number) => app.evaluate((_e, [n, selectedIndex]) => {
  ;(globalThis as Main).bar!.orderedItems.filter((i) => i.type !== 'spacer')[n!]!.onInteraction!({ selectedIndex, isSelected: true })
}, [at, segment] as const)
const sent = (page: Page, name: string) => page.evaluate((n) => (globalThis as unknown as { fakeSent: [string, unknown][] }).fakeSent.filter(([m]) => m === n).map(([, p]) => p), name)
/** longer than a double touch */
const aMoment = (page: Page) => page.waitForTimeout(450)

const RED = '#ff0000', SEARCH = 'Search everything', CANCEL = '✕\u2002Cancel'
const top = (page: Page) => page.locator('.top')
const pinned = (page: Page) => page.locator('.pins [aria-pressed=true]')

test.describe('with a vehicle', () => {
  test.use({ query: 'fake=1' })
  test.beforeEach(async ({ started: { app, page } }) => {
    await page.locator('.pins button').first().waitFor()
    await follow(app)
    await go(page, 'PLAN')
    await expect.poll(async () => (await shown(app))?.[0]).toBe('FLY [PLAN] SETUP SITL')
  })
  const toFly = async (app: ElectronApplication, page: Page) => {
    await touch(app, 0, 0)
    await expect(page.getByRole('main', { name: 'FLY' })).toBeVisible()
    await expect.poll(async () => (await shown(app))?.[0]).toBe('[FLY] PLAN SETUP SITL')
    await expect.poll(async () => (await shown(app))?.[3]).toMatch(/^Mode: /)
  }

  test('FLY has the arming, red both ways, and the modes, each a menu that can be left', async ({ started: { app, page } }) => {
    await toFly(app, page)
    const modes = await page.locator('.pins button').allTextContents()
    const armed = (await top(page).getByRole('button', { name: 'Armed', exact: true }).count()) > 0
    const now = (await pinned(page).textContent())!
    const main = [`[FLY] PLAN SETUP SITL`, '|', `${armed ? 'Armed' : 'Disarmed'} ${RED}`, `Mode: ${now}\u2002▾`, SEARCH]
    const list = (on: string) => modes.map((m) => (m === on ? `[${m}]` : m)).join(' ')
    expect(await shown(app)).toEqual(main)

    // each menu, and out of it with nothing sent
    await touch(app, 2)
    expect(await shown(app)).toEqual([CANCEL, `${armed ? 'Disarm' : 'Arm'} ${RED}`, SEARCH])
    await touch(app, 0)
    expect(await shown(app)).toEqual(main)
    await touch(app, 3)
    expect(await shown(app)).toEqual([CANCEL, list(now), SEARCH])
    await touch(app, 0)
    expect(await shown(app)).toEqual(main)
    expect(await sent(page, 'vehicle.setMode')).toHaveLength(0)

    // a double touch of Mode picks none
    const other = modes.findIndex((m) => m !== now)
    await touch(app, 3)
    await touch(app, 1, other)
    expect(await shown(app)).toEqual([CANCEL, list(now), SEARCH])
    await aMoment(page)
    expect(await sent(page, 'vehicle.setMode')).toHaveLength(0)
    await touch(app, 1, other)
    await expect(pinned(page)).toHaveText(modes[other]!)
    expect(await sent(page, 'vehicle.setMode')).toMatchObject([{ mode: modes[other] }])
    await expect.poll(async () => (await shown(app))?.[3]).toBe(`Mode: ${modes[other]}\u2002▾`)

    if (armed) {
      await touch(app, 2)
      await aMoment(page)
      await touch(app, 1)
      await expect(top(page).getByRole('button', { name: 'Disarmed', exact: true })).toBeVisible()
      await expect.poll(async () => (await shown(app))?.[2]).toBe(`Disarmed ${RED}`)
    }
    const before = (await sent(page, 'vehicle.arm')).length
    await touch(app, 2)
    await aMoment(page)
    await touch(app, 1)
    const question = page.getByRole('alertdialog')
    await expect(question).toContainText('Arm Vehicle')
    // while it asks, the bar does nothing
    await touch(app, 0, 1)
    await touch(app, 4)
    await page.waitForTimeout(300)
    await expect(page.getByRole('main', { name: 'FLY' })).toBeVisible()
    await expect(page.getByRole('combobox', { name: SEARCH })).toHaveCount(0)
    expect(await sent(page, 'vehicle.arm')).toHaveLength(before)
    await question.getByRole('button', { name: 'Arm', exact: true }).click()
    await expect(top(page).getByRole('button', { name: 'Armed', exact: true })).toBeVisible()
  })

  test('a menu closes with the screen, and one of the arming with the arming', async ({ started: { app, page } }) => {
    await toFly(app, page)
    await touch(app, 3)
    expect((await shown(app))![0]).toBe(CANCEL)
    await go(page, 'PLAN')
    await expect.poll(async () => (await shown(app))?.[0]).toBe('FLY [PLAN] SETUP SITL')
    await toFly(app, page)
    const armed = (await top(page).getByRole('button', { name: 'Armed', exact: true }).count()) > 0
    await touch(app, 2)
    expect((await shown(app))![0]).toBe(CANCEL)
    await top(page).getByRole('button', { name: armed ? 'Armed' : 'Disarmed', exact: true }).click()
    if (!armed) await page.getByRole('alertdialog').getByRole('button', { name: 'Arm', exact: true }).click()
    await expect.poll(async () => (await shown(app))?.[2]).toBe(`${armed ? 'Disarmed' : 'Armed'} ${RED}`)
  })

  test('PLAN has Read and Write, which do what its own buttons do', async ({ started: { app, page } }) => {
    await expect.poll(() => shown(app)).toEqual(['FLY [PLAN] SETUP SITL', '|', 'Read', 'Write', SEARCH])
    await touch(app, 2)
    // it asks before it clears a plan that is there
    const question = page.getByRole('alertdialog')
    await expect(question.or(page.getByRole('dialog', { name: 'Read' })).first()).toBeVisible()
    if (await question.isVisible()) await question.getByRole('button', { name: 'OK' }).click()
    await expect.poll(async () => (await sent(page, 'plan.read')).length).toBe(1)
    await expect(page.locator('dialog:modal')).toHaveCount(0)
    await touch(app, 3)
    await expect.poll(async () => {
      // what is wrong with the made-up plan is asked about, as with the button
      const go = question.getByRole('button', { name: /^(OK|Yes)$/ })
      if (await go.count()) await go.first().click()
      return (await sent(page, 'plan.write')).length
    }).toBe(1)
  })
})

test('without a vehicle: the screens, and what each has; the search on all', async ({ started: { app, page } }) => {
  await follow(app)
  await go(page, 'PLAN')
  await expect.poll(() => shown(app)).toEqual(['FLY [PLAN] SETUP SITL', '|', '(Read)', '(Write)', SEARCH])
  await touch(app, 0, 0)
  await expect.poll(() => shown(app)).toEqual(['[FLY] PLAN SETUP SITL', SEARCH])
  await touch(app, 0, 3)
  await expect.poll(() => shown(app)).toEqual(['FLY PLAN SETUP [SITL]', '|', 'Start #00b33c', SEARCH])
  await page.getByRole('checkbox', { name: 'Swarm on' }).click()
  await expect.poll(async () => (await shown(app))?.[2]).toBe('Start Swarm #00b33c')
  await page.getByRole('checkbox', { name: 'Swarm on' }).click()
  await touch(app, 1)
  await expect(page.getByRole('combobox', { name: SEARCH })).toBeFocused()
})
