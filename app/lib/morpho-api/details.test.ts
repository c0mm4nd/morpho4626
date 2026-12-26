import { describe, expect, it } from 'vitest'
import { mergeSameRange } from './details'

const merge = (s?: number[], a?: number[]) => [...(s ?? []).map((x) => `s${x}`), ...(a ?? []).map((x) => `a${x}`)]

describe('mergeSameRange', () => {
  it('merges only payloads from the same range', () => {
    expect(mergeSameRange({ lookback: 'ninety_days', rows: [1] }, { lookback: 'ninety_days', rows: [2] }, 'ninety_days', merge)).toEqual(['s1', 'a2'])
  })
  it('never mixes a 90D state placeholder with a 30D APY placeholder while 7D loads', () => {
    const out = mergeSameRange({ lookback: 'ninety_days', rows: [1] }, { lookback: 'thirty_days', rows: [2] }, 'seven_days', merge)
    expect(out).toEqual(['s1'])
  })
  it('prefers the side that matches the requested range', () => {
    expect(mergeSameRange({ lookback: 'thirty_days', rows: [1] }, { lookback: 'seven_days', rows: [2] }, 'seven_days', merge)).toEqual(['a2'])
    expect(mergeSameRange({ lookback: 'seven_days', rows: [1] }, { lookback: 'thirty_days', rows: [2] }, 'seven_days', merge)).toEqual(['s1'])
  })
  it('handles missing sides', () => {
    expect(mergeSameRange(undefined, undefined, 'seven_days', merge)).toBeUndefined()
    expect(mergeSameRange(undefined, { lookback: 'one_year', rows: [3] }, 'seven_days', merge)).toEqual(['a3'])
  })
})
