import { concatHex, encodeAbiParameters, numberToHex, padHex, type Hex } from 'viem'
import { describe, expect, it } from 'vitest'
import { resolveSellOffsets } from './velora'

const word = (n: bigint) => padHex(numberToHex(n), { size: 32 })

describe('resolveSellOffsets', () => {
  it('trusts the SDK table when it points at the sold amount (swapExactAmountIn)', () => {
    // selector | executor | srcToken | destToken | fromAmount(100) | toAmount(132) | quotedAmount(164)
    const data = concatHex(['0xe3ead59e', word(1n), word(2n), word(3n), word(1000n), word(990n), word(995n), word(0n)])
    expect(resolveSellOffsets(data, 'swapExactAmountIn', 1000n, 995n)).toEqual({ exactAmount: 100n, limitAmount: 132n, quotedAmount: 164n })
  })

  it('finds the amounts behind the dynamic ABI head of swapExactAmountInOnUniswapV3', () => {
    const struct = encodeAbiParameters(
      [{ type: 'tuple', components: [
        { type: 'address' }, { type: 'address' }, { type: 'uint256' }, { type: 'uint256' }, { type: 'uint256' },
        { type: 'bytes32' }, { type: 'address' }, { type: 'bytes' },
      ] }, { type: 'uint256' }, { type: 'bytes' }],
      [['0x0000000000000000000000000000000000000001', '0x0000000000000000000000000000000000000002', 1000n, 990n, 995n,
        padHex('0x', { size: 32 }), '0x0000000000000000000000000000000000000003', '0x1234'], 0n, '0x'],
    )
    const data = concatHex(['0x876a02f6', struct]) as Hex
    expect(resolveSellOffsets(data, 'swapExactAmountInOnUniswapV3', 1000n, 995n)).toEqual({ exactAmount: 164n, limitAmount: 196n, quotedAmount: 228n })
  })

  it('fails closed when the amounts are not in the calldata', () => {
    expect(() => resolveSellOffsets(concatHex(['0xe3ead59e', word(1n), word(2n), word(3n)]), 'swapExactAmountIn', 1000n, 995n)).toThrow()
  })
})
