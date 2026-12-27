import { erc20Abi, erc721Abi, zeroAddress, type PublicClient } from 'viem'
import { readFluidState } from '../../lending/fluid'
import { fluidResolverAbi as abi, resolver } from '../../protocols/positions/fluid'
import { requireCleared } from '../execution'
import { permissionRead } from '../permissions'
import { router, usdc, weth } from '../pool/route'
import { factory, liquidity, market, vault, wsteth, type FluidRequest } from './route'

type Target = Pick<FluidRequest, 'user' | 'direction' | 'nft'>
export function probes({ user, direction, nft }: Target) {
  const open = direction === 'open'
  const grants = [
    permissionRead(user, { kind: 'allowance', token: open ? usdc : wsteth, spender: router }),
    permissionRead(user, { kind: 'allowance', token: open ? wsteth : usdc, spender: vault }),
  ] as const
  const balance = (address: typeof wsteth | typeof weth | typeof usdc) => ({
    address, abi: erc20Abi, functionName: 'balanceOf', args: [router],
  } as const)
  const transit = [balance(wsteth), balance(weth), balance(usdc)] as const
  const owner = { address: factory, abi: erc721Abi, functionName: 'ownerOf', args: [nft] } as const
  const position = { address: resolver[1]!, abi, functionName: 'positionByNftId', args: [nft] } as const
  const raw = { address: resolver[1]!, abi, functionName: 'getPositionDataRaw', args: [vault, nft] } as const
  return { grants, transit, owner, position, raw }
}

export async function readTarget(client: PublicClient, blockNumber: bigint, req: Target) {
  const { grants, transit, owner } = probes(req)
  const [{ state, word, data, position }, [registered, holder, a, b, ...balances]] = await Promise.all([
    readFluidState(client, market, req.user, req.nft, blockNumber),
    client.multicall({ blockNumber, allowFailure: false, contracts: [
      { address: resolver[1]!, abi, functionName: 'vaultByNftId', args: [req.nft] }, owner, ...grants, ...transit,
    ] as const }),
  ])
  const c = data.constantVariables
  if (registered !== vault || holder !== req.user || !position || position.isLiquidated ||
      c.vaultId !== 14n || c.factory !== factory || c.liquidity !== liquidity || c.operateImplementation !== vault ||
      c.supplyToken.token1 !== zeroAddress || c.borrowToken.token1 !== zeroAddress ||
      data.configs.oracle !== '0xfd11fB5207D586f8B39b9855beb46cbF8d016d0d') {
    throw Error('Only a wallet-owned, non-liquidated Fluid T1 #14 NFT is supported.')
  }
  requireCleared(balances, [], [])
  return { state, word, currentGrants: [a, b], rate: BigInt.asIntN(256, data.pricesAndRates[11]), gap: data.configs.withdrawalGap }
}
