import { describe, expect, it } from 'vitest'
import { amountAxis, axisTicks, niceStep, percentAxis, stepDecimals } from './TimeSeriesChart'

const unique = (labels: string[]) => new Set(labels).size === labels.length
const labels = (min: number, max: number, axis: typeof percentAxis) => {
  const ticks = axisTicks(min, max)
  return ticks.map(axis(ticks))
}

describe('explicit ticks with step-based precision', () => {
  it('snaps steps to 1/2/2.5/5 × 10^k', () => {
    expect(niceStep(0.06)).toBeCloseTo(0.02)
    expect(niceStep(1)).toBeCloseTo(0.25)
    expect(niceStep(15_100)).toBe(5000)
  })
  it('counts decimals relative to scale', () => {
    expect(stepDecimals(2.5)).toBe(1)
    expect(stepDecimals(0.015)).toBe(3)
    expect(stepDecimals(2000)).toBe(0)
    expect(stepDecimals(0.05000000000000001)).toBe(2)
    expect(stepDecimals(2e-8)).toBe(8)
  })
  it('anchors at zero and covers the data', () => {
    expect(axisTicks(0, 0.041)).toEqual([0, 0.02, 0.04, 0.06])
    expect(axisTicks(12_000, 15_100)).toEqual([0, 5000, 10000, 15000, 20000])
    expect(axisTicks(0, 0)).toEqual([0, 0.25, 0.5, 0.75, 1])
    expect(axisTicks(-0.002, 0)).toEqual([-0.002, -0.0015, -0.001, -0.0005, 0])
  })
  it('keeps small-amount ticks distinct (round 16: 0.041 max)', () => {
    const l = labels(0, 0.041, amountAxis)
    expect(l).toEqual(['0', '0.02', '0.04', '0.06'])
    expect(unique(labels(0, 1, amountAxis))).toBe(true)
  })
  it('uses one compact unit with step decimals', () => {
    expect(labels(0, 10_000, amountAxis)).toEqual(['0', '2.5K', '5.0K', '7.5K', '10.0K'])
  })
  it('keeps small negative percentages distinct', () => {
    expect(labels(-0.002, 0, percentAxis)).toEqual(['-0.20%', '-0.15%', '-0.10%', '-0.05%', '0.00%'])
  })
  it('does not collapse tiny APYs to 0% (round 16 regression)', () => {
    const l = labels(0, 8e-10, percentAxis)
    expect(unique(l)).toBe(true)
    expect(l.at(-1)).toBe('0.00000008%')
  })
  it('switches to scientific notation for extreme values (round 17)', () => {
    const l = labels(2e-26, 6.2e-25, percentAxis)
    expect(unique(l)).toBe(true)
    expect(l[0]).toBe('0%')
    expect(l.at(-1)).toBe('8e-23%')
    expect(labels(0, 8e-10, percentAxis).at(-1)).toBe('0.00000008%')
  })
})
