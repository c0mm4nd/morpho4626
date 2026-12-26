import { describe, expect, it } from 'vitest'
import { amountAxis, niceStep, percentAxis, stepDecimals } from './TimeSeriesChart'

const unique = (labels: string[]) => new Set(labels).size === labels.length

describe('axis precision follows the tick step', () => {
  it('snaps steps like Recharts', () => {
    expect(niceStep(0, 0.06)).toBeCloseTo(0.02)
    expect(niceStep(0, 1)).toBeCloseTo(0.25)
    expect(niceStep(12_000, 15_100)).toBe(5000)
    expect(stepDecimals(2.5)).toBe(1)
    expect(stepDecimals(0.015)).toBe(3)
  })
  it('keeps small-amount ticks distinct', () => {
    const f = amountAxis(0, 0.06)
    expect([0, 0.015, 0.03, 0.045, 0.06].map(f)).toEqual(['0.000', '0.015', '0.030', '0.045', '0.060'])
    const g = amountAxis(0, 1)
    expect(unique([0, 0.25, 0.5, 0.75, 1].map(g))).toBe(true)
  })
  it('uses one compact unit with step decimals', () => {
    const f = amountAxis(0, 10_000)
    expect([0, 2500, 5000, 7500, 10000].map(f)).toEqual(['0.0K', '2.5K', '5.0K', '7.5K', '10.0K'])
  })
  it('keeps small negative percentage ticks distinct', () => {
    const f = percentAxis(-0.002, 0)
    expect([-0.002, -0.0015, -0.001, -0.0005, 0].map(f)).toEqual(['-0.20%', '-0.15%', '-0.10%', '-0.05%', '0.00%'])
  })
})
