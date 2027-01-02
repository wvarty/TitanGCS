/** Alt+C turns the clouds off, and back to those there were (map/cloud-setting.ts). */
import { expect, it, vi } from 'vitest'

vi.mock('../src/stores/clients.ts', () => ({ desktop: { call: () => Promise.resolve(), on: () => undefined } }))

it('has the kind of clouds back that was chosen', async () => {
  const { cloudKind, toggleClouds } = await import('../src/map/cloud-setting.ts'), { writeSetting } = await import('../src/stores/settings.ts')
  const pressed = () => { toggleClouds(); return cloudKind() }
  expect([cloudKind(), pressed(), pressed()]).toEqual(['Decorative', 'Off', 'Decorative'])
  writeSetting('Weather_Clouds', 'Realtime')
  expect([pressed(), pressed()]).toEqual(['Off', 'Realtime'])
  // with Limited there are none, and what was chosen stays for Full
  writeSetting('Map_Quality', 'Limited')
  expect([cloudKind(), pressed()]).toEqual(['Off', 'Off'])
  writeSetting('Map_Quality', 'Full')
  expect(cloudKind()).toBe('Realtime')
})
