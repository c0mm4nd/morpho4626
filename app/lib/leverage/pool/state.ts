import { erc20Abi, isAddressEqual, keccak256, parseAbi, toHex, type Address, type PublicClient } from 'viem'
import { readPool } from '../../pool/read'
import type { ContractCall } from '../../tx/useTxFlow'
import { requireCleared } from '../execution'
import { permissionRead } from '../permissions'
import { adapter, augustus, bundler, ga, markets, migration, morpho, router, usdc, weth, type PoolRequest } from './route'

export const abi = parseAbi([
  'function getReserveNormalizedIncome(address) view returns (uint256)',
  'function getReserveNormalizedVariableDebt(address) view returns (uint256)',
  'function scaledBalanceOf(address) view returns (uint256)',
  'function AAVE_V3_POOL() view returns (address)',
  'function AUGUSTUS_REGISTRY() view returns (address)',
  'function isValidAugustus(address) view returns (bool)',
  'function quoteExactInput(bytes,uint256) returns (uint256)',
  'function quoteExactOutput(bytes,uint256) returns (uint256)',
])
type Scope = Pick<PoolRequest, 'user' | 'protocol' | 'direction' | 'atomic'>
export function probes({ protocol, user, direction, atomic }: Scope) {
  const { pool, variable, aToken } = markets[protocol]
  const open = direction === 'open'
  const grant = (owner: Address, token: Address, spender: Address) => permissionRead(owner, { kind: 'allowance', token, spender })
  const grants = atomic
    ? [grant(user, open ? weth : usdc, pool), grant(user, open ? usdc : weth, router)]
    : [grant(user, aToken, ga)]
  const holders: Address[] = atomic ? [router] : [bundler, ga, migration, adapter]
  const tokens: Address[] = atomic ? [weth, usdc] : [weth, usdc, aToken]
  const balances = holders.flatMap(owner => tokens.map(address =>
    ({ address, abi: erc20Abi, functionName: 'balanceOf', args: [owner] } as const)))
  const delegates: Address[] = [pool, router, bundler, ga, migration, adapter, augustus, '0xB1C777BE7965dCdE810645497CC1e6e5997BD6C5']
  const cleanup: ContractCall[] = [
    ...balances,
    ...(!atomic ? [grant(migration, usdc, pool), grant(adapter, weth, augustus)] : []),
    ...delegates.map(spender => permissionRead(user, { kind: 'delegation', token: variable, spender })),
  ]
  const shares: ContractCall[] = [
    { address: aToken, abi, functionName: 'scaledBalanceOf', args: [user] },
    { address: variable, abi, functionName: 'scaledBalanceOf', args: [user] },
    { address: pool, abi, functionName: 'getReserveNormalizedIncome', args: [weth] },
    { address: pool, abi, functionName: 'getReserveNormalizedVariableDebt', args: [usdc] },
  ]
  return { grants, cleanup, shares, balanceCount: balances.length }
}

async function checkFlash(client: PublicClient, blockNumber: bigint, amount: bigint) {
  const [pool, registry, available] = await client.multicall({ blockNumber, allowFailure: false, contracts: [
    { address: migration, abi, functionName: 'AAVE_V3_POOL' },
    { address: adapter, abi, functionName: 'AUGUSTUS_REGISTRY' },
    { address: usdc, abi: erc20Abi, functionName: 'balanceOf', args: [morpho] },
  ] })
  if (!isAddressEqual(pool, markets.aave.pool) || available < amount ||
      !isAddressEqual(registry, '0xa68bEA62Dc4034A689AA0F58A76681433caCa663') ||
      !await client.readContract({ blockNumber, address: registry, abi, functionName: 'isValidAugustus', args: [augustus] })) {
    throw Error('Aave migration adapter, Augustus registry or Morpho liquidity unavailable.')
  }
}

export async function readPair(client: PublicClient, block: bigint, req: Scope & { repayCap: bigint }) {
  const { user, protocol, atomic } = req
  const market = markets[protocol]
  const target = { user, protocol, chainId: 1, pool: market.pool }
  const { grants, cleanup, balanceCount } = probes(req)
  const [c, d, permissions] = await Promise.all([
    readPool(client, { ...target, asset: weth, aToken: market.aToken, decimals: 18 }, block),
    readPool(client, { ...target, asset: usdc, aToken: market.cash, decimals: 6 }, block),
    client.multicall({ blockNumber: block, allowFailure: false, contracts: [...grants, ...cleanup] }),
    !atomic && checkFlash(client, block, req.repayCap),
  ])
  if (permissions.length !== grants.length + cleanup.length || permissions.some(p => typeof p !== 'bigint')) throw Error('Incomplete permission reads.')
  const amounts = permissions as bigint[]
  const shared = amounts.slice(grants.length)
  requireCleared(shared.slice(0, balanceCount), shared.slice(balanceCount), [])
  validatePair(c, d, protocol)
  const poolSnapshot = keccak256(toHex([c.scaledSupply, d.scaledDebt, d.scaledSupply, c.reserve.collateral].join('/')))
  return { c, d, poolSnapshot, currentGrants: amounts.slice(0, grants.length) }
}

type ReserveState = Awaited<ReturnType<typeof readPool>>
export function validatePair(c: ReserveState, d: ReserveState, protocol: Scope['protocol']) {
  const market = markets[protocol]
  if (c.isolation === 'unknown' || d.isolation === 'unknown' || !isAddressEqual(d.reserve.variable, market.variable)) {
    throw Error('Unsupported Pool revision or debt token.')
  }
  if (c.mode || d.mode || [c, d].some(r => r.reserve.ceiling || r.reserve.siloed)) throw Error('Isolation, siloed debt and e-mode are unsupported.')
  if (c.scaledDebt || d.reserve.collateral || c.reserve.stableDebt || d.reserve.stableDebt ||
      !!c.scaledSupply !== c.reserve.collateral || c.others.some(p => !isAddressEqual(p.token, usdc)) ||
      d.others.some(p => !isAddressEqual(p.token, weth))) {
    throw Error('Only WETH collateral and variable USDC debt are supported. Other positions change Pool borrowing power and withdrawal limits.')
  }
}
export type PairState = Awaited<ReturnType<typeof readPair>>
