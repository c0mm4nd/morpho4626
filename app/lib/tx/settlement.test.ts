import { encodeAbiParameters, encodeEventTopics, erc20Abi, erc4626Abi, parseAbi, parseAbiParameters, type Address, type TransactionReceipt } from 'viem'
import { expect, it } from 'vitest'
import { poolSettlement, vaultSettlement } from './settlement'

const pool = '0x1111111111111111111111111111111111111111'
const token = '0x2222222222222222222222222222222222222222'
const user = '0x3333333333333333333333333333333333333333'
const mock = (...logs: unknown[]) => ({ logs }) as TransactionReceipt
const amounts = (...values: bigint[]) => encodeAbiParameters(values.map(() => ({ type: 'uint256' })), values)
const abi = parseAbi([
  'event Repay(address indexed reserve,address indexed user,address indexed repayer,uint256 amount,bool useATokens)',
  'event Withdraw(address indexed reserve,address indexed user,address indexed to,uint256 amount)',
])

it('reports only this pool, reserve, wallet and payer, even after a concurrent repayment', () => {
  const log = (address: Address, repayer: Address) => ({
    address, topics: encodeEventTopics({ abi, eventName: 'Repay', args: { reserve: token, user, repayer } }),
    data: encodeAbiParameters(parseAbiParameters('uint256,bool'), [7000003n, false]),
  })
  const settle = poolSettlement(pool, user, token, 6, 'USDC', true, 9000000n, false)
  expect(settle(mock(log(token, user), log(pool, token)))).toBeUndefined()
  expect(settle(mock(log(pool, user)))).toBe('Repaid 7.000003 USDC (debt fully repaid, 9 requested)')
})

it('reports max withdrawals from the Pool event', () => {
  const receipt = mock({ address: pool, topics: encodeEventTopics({ abi, eventName: 'Withdraw', args: { reserve: token, user, to: user } }),
    data: amounts(5000000n) })
  expect(poolSettlement(pool, user, token, 6, 'USDC', false, 6000000n, true)(receipt)).toBe('Withdrew 5 USDC (6 estimated)')
})

it('keeps adapter history separate from the withdrawal and the refund due', () => {
  const receipt = mock({ address: token, topics: encodeEventTopics({ abi: erc4626Abi, eventName: 'Withdraw',
    args: { sender: pool, receiver: user, owner: pool } }), data: amounts(3000000n, 2611458n) },
  { address: token, topics: encodeEventTopics({ abi: erc20Abi, eventName: 'Transfer', args: { from: pool, to: user } }), data: amounts(539981n) })
  expect(vaultSettlement(token, user, 6, 'USDC', 4000000n, { adapter: pool, sent: 2611719n, decimals: 6 })(receipt))
    .toBe('Withdrew 3 USDC (4 requested) · 0.000261 unused shares returned · Includes historical adapter balance (+0.53972 shares)')
})
