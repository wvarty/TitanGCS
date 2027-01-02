import { expect, it } from 'vitest'
import { modelAt, modelCloudOf } from '../src/map/model-cloud.ts'
import { fieldIn } from '../src/map/wind.ts'

const grid = { width: 4, height: 3, north: 90, west: 0, step: 90 }

it('takes the cloud of all the air now, and not its mean over some hours', () => {
  const index = '1:0:d=1:TCDC:1000 mb:4 hour fcst:\n2:100:d=1:TCDC:entire atmosphere:0-4 hour ave fcst:\n3:200:d=1:TCDC:entire atmosphere:4 hour fcst:\n4:300:d=1:HGT:cloud ceiling:4 hour fcst:\n'
  expect(fieldIn(index, 'TCDC', 'entire atmosphere')).toEqual([200, 299])
})

it('has it from pole to pole, and nothing that is of less than the world', () => {
  const values = Float32Array.from([100, 100, 100, 100, 0, 40, -0.1, 100.2, 20, 20, 20, 20])
  expect([...modelCloudOf({ ...grid, values }).cloud]).toEqual([255, 255, 255, 255, 0, 102, 0, 255, 51, 51, 51, 51])
  expect(() => modelCloudOf({ ...grid, step: 45, values })).toThrow(RangeError)
})

it('lies with its first column at Greenwich, half way across the map', () => {
  // the middle of a pixel is its place: a quarter of the world is a column here
  const at = modelAt({ width: 4, height: 3, west: 0, cloud: new Uint8Array(12) }, 0.5, 0.5, 1)
  expect((0.5 - at[3]) * 4).toBeCloseTo(0.5)
})
