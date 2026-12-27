import type { QueryClient } from '@tanstack/react-query'
import { erc20Abi, erc4626Abi, type Address } from 'viem'
import type { Config } from 'wagmi'
import { readContracts } from 'wagmi/actions'
import { bridgedAssets, savingsAbi } from '../savings'
import type { Discovery } from '@/lib/dashboard/other'

export type Context = { chainId: number; user: Address; config: Config; client: QueryClient; signal: AbortSignal }
type Call = { address: Address; abi: readonly unknown[]; functionName: string; args?: readonly unknown[] }

/** Preserve call order and failures, including partially failed multicalls. */
export async function batch<T>({ config, chainId, signal }: Context, calls: Call[], blockNumber?: bigint) {
  if (!calls.length) return []
  // A 4 KiB calldata budget groups up to 60 Lista position reads per Dashboard RPC.
  const read = (subset: Call[]) => readContracts(config, {
    contracts: subset.map((call) => ({ ...call, chainId })) as never, blockNumber, allowFailure: true, batchSize: 4096,
  }) as Promise<{ status: string; result?: T }[]>
  const results = await read(calls)
  const values = calls.map((_, i) => results[i]?.status === 'success' ? results[i].result : undefined)
  const missing = values.flatMap((value, i) => value === undefined ? [i] : [])
  if (!missing.length || signal.aborted) return values

  // Retry only missing calls on this chain, once, at the original block.
  // Keep the successful slots even if the whole second request fails.
  await new Promise(resolve => setTimeout(resolve, 750))
  if (signal.aborted) return values
  let timer: ReturnType<typeof setTimeout>
  const deadline = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new Error('Position retry timed out')), 12_000)
  })
  const retry = await Promise.race([read(missing.map(i => calls[i])), deadline])
    .catch(() => []).finally(() => clearTimeout(timer))
  missing.forEach((index, i) => {
    if (retry[i]?.status === 'success') values[index] = retry[i].result
  })
  return values
}

export async function metadata(ctx: Context, assets: Address[]) {
  const values = await batch<string | number>(ctx, assets.flatMap((address) =>
    ['symbol', 'decimals'].map((functionName) => ({ address, abi: erc20Abi, functionName }))))
  return assets.map((asset, i) => ({
    asset, symbol: String(values[2 * i] ?? asset), decimals: values[2 * i + 1] as number | undefined,
  }))
}

export async function deposits(ctx: Context, protocol: 'spark' | 'lista', vaults: { address: Address; name: string; bridgedAsset?: Address; oracle?: Address }[]) {
  const result: Discovery = { holdings: [] }
  const shares = await batch<bigint>(ctx, vaults.map(({ address }) => ({
    address, abi: erc4626Abi, functionName: 'balanceOf', args: [ctx.user],
  })))
  const owned = vaults.flatMap((v, i) => {
    const balance = shares[i]
    if (balance == null) result.partial = true
    return balance ? [{ ...v, balance }] : []
  })
  // ERC-4626 shares and underlying asset base units can have different scales.
  const values = await batch<Address | bigint>(ctx, owned.flatMap(({ address, balance, bridgedAsset, oracle }): Call[] =>
    bridgedAsset && oracle ? [{ address: oracle, abi: savingsAbi, functionName: 'getConversionRate' }] : [
      { address, abi: erc4626Abi, functionName: 'asset' },
      { address, abi: erc4626Abi, functionName: 'convertToAssets', args: [balance] },
    ]))
  let index = 0
  const converted = owned.map((v) => {
    const asset = v.bridgedAsset ?? values[index++] as Address | undefined
    const raw = values[index++] as bigint | undefined
    return { ...v, asset, assets: v.bridgedAsset ? bridgedAssets(v.balance, raw) : raw }
  })
  const tokens = await metadata(ctx, converted.map((v) => v.asset ?? v.address))
  converted.forEach(({ address, name, asset, assets }, i) => {
    const token = tokens[i]!
    const amount = asset && token.decimals != null ? assets ?? null : null
    result.holdings.push({ label: name, balances: [{
      side: 'Deposited', asset, symbol: token.symbol, decimals: token.decimals ?? 0, amount,
      depositKey: `${protocol}:${ctx.chainId}:${address.toLowerCase()}`, href: `/earn/${protocol}/${ctx.chainId}/${address}`,
    }] })
  })
  return result
}
