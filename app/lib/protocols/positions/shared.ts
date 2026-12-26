import type { QueryClient } from '@tanstack/react-query'
import { erc20Abi, erc4626Abi, type Address } from 'viem'
import type { Config } from 'wagmi'
import { readContracts } from 'wagmi/actions'
import type { Discovery } from '@/lib/dashboard/other'

export type Context = { chainId: number; user: Address; config: Config; client: QueryClient; signal: AbortSignal }
type Call = { address: Address; abi: readonly unknown[]; functionName: string; args?: readonly unknown[] }

/** Preserve call order and failures, including partially failed multicalls. */
export async function batch<T>({ config, chainId }: Context, calls: Call[]) {
  if (!calls.length) return []
  const results = await readContracts(config, {
    contracts: calls.map((call) => ({ ...call, chainId })) as never, allowFailure: true,
  }) as { status: string; result?: T }[]
  return results.map((r) => r.status === 'success' ? r.result : undefined)
}

export async function metadata(ctx: Context, assets: Address[]) {
  const values = await batch<string | number>(ctx, assets.flatMap((address) =>
    ['symbol', 'decimals'].map((functionName) => ({ address, abi: erc20Abi, functionName }))))
  return assets.map((asset, i) => ({
    symbol: String(values[2 * i] ?? asset), decimals: values[2 * i + 1] as number | undefined,
  }))
}

export async function deposits(ctx: Context, protocol: 'spark' | 'lista', vaults: { address: Address; name: string }[]) {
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
  const values = await batch<Address | bigint>(ctx, owned.flatMap(({ address, balance }) => [
    { address, abi: erc4626Abi, functionName: 'asset' },
    { address, abi: erc4626Abi, functionName: 'convertToAssets', args: [balance] },
  ]))
  const tokens = await metadata(ctx, owned.map((v, i) => (values[i * 2] as Address | undefined) ?? v.address))
  owned.forEach(({ address, name }, i) => {
    const token = tokens[i]!
    const raw = values[2 * i + 1]
    const amount = values[2 * i] && token.decimals != null && typeof raw === 'bigint' ? raw : null
    result.holdings.push({ label: name, balances: [{
      side: 'Deposited', symbol: token.symbol, decimals: token.decimals ?? 0, amount,
      depositKey: `${protocol}:${ctx.chainId}:${address.toLowerCase()}`, href: `/earn/${protocol}/${ctx.chainId}/${address}`,
    }] })
  })
  return result
}
