import { encodeFunctionData, zeroAddress, zeroHash, type Address, type Hex } from 'viem'
import { describe, expect, it } from 'vitest'
import { augustusV6_2ExactInAbi } from './augustusV6_2'
import { verifySellCalldata } from './velora'

const src = '0xC02aaA39b223FE8D0A0e5C4F27eAD9083C756Cc2' as Address
const dst = '0x7f39C581F595B53c5cb19bD0b3f8dA6c935E2Ca0' as Address
const adapter = '0x03b5259Bd204BfD4A616E5B79b0B786d90c6C38f' as Address
const stranger = '0x000000000000000000000000000000000000dEaD' as Address
type Method = (typeof augustusV6_2ExactInAbi)[number]['name']

function sample(name: Method, { from = 1000n, min = 990n, quoted = 995n, beneficiary = adapter as Address, tail = '0x' as Hex } = {}): Hex {
  const fragment = augustusV6_2ExactInAbi.find((f) => f.name === name)!
  const value = (c: { name: string; type: string; components?: readonly { name: string; type: string }[] }): unknown => {
    if (c.type === 'tuple') return Object.fromEntries(c.components!.map((x) => [x.name, value(x)]))
    if (c.name === 'srcToken') return src
    if (c.name === 'destToken') return dst
    if (c.name === 'beneficiary') return beneficiary
    if (c.name === 'beneficiaryAndApproveFlag') return BigInt(beneficiary)
    if (c.name === 'fromAmount') return from
    if (c.name === 'toAmount') return min
    if (c.name === 'quotedAmount') return quoted
    if (c.type === 'address') return zeroAddress
    if (c.type === 'bytes32') return zeroHash
    if (c.type === 'bytes') return tail
    return 0n
  }
  return encodeFunctionData({ abi: augustusV6_2ExactInAbi, functionName: name, args: fragment.inputs.map(value) as never })
}

const expected = (contractMethod: string, overrides = {}) => ({
  contractMethod, srcToken: src, dstToken: dst, srcAmount: 1000n, quotedAmount: 995n, minAmount: 985n, paraswapAdapter: adapter, ...overrides,
})

describe('verifySellCalldata', () => {
  it.each([
    ['swapExactAmountIn', 100n],
    ['swapExactAmountInOnBalancerV2', 4n],
    ['swapExactAmountInOnCurveV1', 132n],
    ['swapExactAmountInOnCurveV2', 196n],
    ['swapExactAmountInOnUniswapV2', 164n],
    ['swapExactAmountInOnUniswapV3', 164n],
  ] as const)('derives %s offsets from the ABI layout', (method, exact) => {
    const result = verifySellCalldata(sample(method), expected(method))
    expect(result.offsets).toEqual({ exactAmount: exact, limitAmount: exact + 32n, quotedAmount: exact + 64n })
    expect(result.limit).toBe(990n)
  })

  it('ignores look-alike words in dynamic tails and pointers', () => {
    // Dynamic `pools` bytes that contain the same amounts must not be mistaken for the struct fields.
    const tail = `0x${[1000n, 990n, 995n].map((n) => n.toString(16).padStart(64, '0')).join('')}` as Hex
    expect(verifySellCalldata(sample('swapExactAmountInOnUniswapV3', { tail }), expected('swapExactAmountInOnUniswapV3')).offsets.exactAmount).toBe(164n)
  })

  it('rejects exact-out, unknown and mismatched methods', () => {
    expect(() => verifySellCalldata('0x7f45767500000000', expected('swapExactAmountOut'))).toThrow(/supported/)
    expect(() => verifySellCalldata(sample('swapExactAmountIn'), expected('swapExactAmountInOnUniswapV3'))).toThrow(/method/)
  })

  it('rejects truncated calldata, bad limits, wrong tokens and third-party beneficiaries', () => {
    const data = sample('swapExactAmountInOnUniswapV3')
    expect(() => verifySellCalldata(data.slice(0, 200) as Hex, expected('swapExactAmountInOnUniswapV3'))).toThrow()
    expect(() => verifySellCalldata(sample('swapExactAmountIn', { min: 996n }), expected('swapExactAmountIn'))).toThrow(/limit/)
    expect(() => verifySellCalldata(sample('swapExactAmountIn', { min: 900n }), expected('swapExactAmountIn'))).toThrow(/slippage/)
    expect(() => verifySellCalldata(sample('swapExactAmountIn'), expected('swapExactAmountIn', { dstToken: src }))).toThrow(/tokens/)
    expect(() => verifySellCalldata(sample('swapExactAmountIn', { from: 999n }), expected('swapExactAmountIn'))).toThrow(/amounts/)
    expect(() => verifySellCalldata(sample('swapExactAmountIn', { beneficiary: stranger }), expected('swapExactAmountIn'))).toThrow(/beneficiary/)
    expect(() => verifySellCalldata(sample('swapExactAmountInOnBalancerV2', { beneficiary: stranger }), expected('swapExactAmountInOnBalancerV2'))).toThrow(/beneficiary/)
    expect(verifySellCalldata(sample('swapExactAmountIn', { beneficiary: zeroAddress }), expected('swapExactAmountIn')).limit).toBe(990n)
  })
})
