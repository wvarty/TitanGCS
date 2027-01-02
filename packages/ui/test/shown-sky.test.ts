/** The rain the maps show (map/shown-sky.ts): FLY's goes on behind PLAN, which has its own. */
import { expect, it } from 'vitest'
import { showRain, useShownRain, type ShownRain } from '../src/map/shown-sky.ts'

it('is that of the map that still shows its own, as another is taken away', () => {
  const rain = (): ShownRain => ({ radar: undefined, field: undefined }), now = () => useShownRain.getState().rain
  const fly = rain(), plan = rain(), newer = rain()
  const noFly = showRain(fly), noPlan = showRain(plan)
  expect(now()).toBe(plan)
  noPlan()
  expect(now()).toBe(fly)
  const noNewer = showRain(newer)
  noFly()
  expect(now()).toBe(newer)
  noNewer()
  expect(now()).toBeUndefined()
})
