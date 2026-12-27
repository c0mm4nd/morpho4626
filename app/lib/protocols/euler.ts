import { useQueries, useQueryClient } from '@tanstack/react-query'
import { useCallback, useMemo } from 'react'
import { getAddress } from 'viem'
import { z } from 'zod'
import { address as addr, decimals, numeric as num, collectPages, uint } from './parse'
import type { LendingRow, ProtocolRows } from './types'

export const EULER_API = 'https://v3.euler.finance/v3'
/** Chains with Euler v2 deployments that the console supports. */
export const EULER_CHAINS = [1, 56, 130, 143, 999, 8453, 9745, 42161, 43114, 59144]

const vaultSchema = z.object({
  chainId: z.number(),
  address: addr,
  name: z.string(),
  symbol: z.string(),
  asset: z.object({ address: addr, symbol: z.string().nullish(), decimals }),
  totalAssets: uint,
  totalBorrows: uint,
  /** Null when Euler has no price for the asset. */
  totalSupplyUsd: num.nullable(),
  totalBorrowsUsd: num.nullable(),
  utilization: num,
  /** Percent (6.66 = 6.66%). */
  supplyApy: num,
  borrowApy: num,
  visibility: z.object({ explorableLend: z.boolean().optional(), explorableBorrow: z.boolean().optional(), status: z.string().optional() }).optional(),
})
export type EulerVault = z.infer<typeof vaultSchema>

const vaultPage = z.object({
  data: z.array(z.unknown()),
  meta: z.object({
    total: z.number().int().nonnegative(), limit: z.number().int().positive().optional(),
    offset: z.number().int().nonnegative().optional(), hasMore: z.boolean().optional(),
  }),
})
export function eulerVaultPages<T extends z.ZodType<{ address: string; chainId: number }>>(
  chainId: number, path: 'evk/vaults' | 'earn/vaults', schema: T, signal?: AbortSignal,
) {
  return collectPages(async (offset) => {
    const response = await fetch(`${EULER_API}/${path}?chainId=${chainId}&limit=100&offset=${offset}`, { signal, headers: { accept: 'application/json' } })
    if (!response.ok) throw new Error(`Euler API ${response.status} on chain ${chainId}`)
    return vaultPage.parse(await response.json())
  }, schema.refine((v) => v.chainId === chainId), (v) => v.address, 100, 50)
}

export function fetchEulerVaults(chainId: number, signal?: AbortSignal) {
  return eulerVaultPages(chainId, 'evk/vaults', vaultSchema, signal)
}

/**
 * One borrowable EVK vault: a single loan asset that accepts several collateral vaults, each with its own LTV
 * (listed on the detail page). Only vaults Euler marks as explorable for borrowing are listed.
 */
export function eulerVaultRow(v: EulerVault): LendingRow {
  // EVK totals and caps use raw asset units. Utilization is a ratio, APYs are percentages.
  const supplied = BigInt(v.totalAssets)
  const borrowed = BigInt(v.totalBorrows)
  const liquidity = supplied > borrowed ? supplied - borrowed : 0n
  const usdPerToken = supplied && supplied > 0n && v.totalSupplyUsd != null ? v.totalSupplyUsd / (Number(supplied) / 10 ** v.asset.decimals) : null
  return {
    protocol: 'euler',
    chainId: v.chainId,
    key: `euler:${v.chainId}:${v.address.toLowerCase()}`,
    href: `/lend/euler/${v.chainId}/${v.address}`,
    kind: 'pool',
    venue: v.name.replace(/^EVK Vault /, ''),
    idLabel: v.symbol,
    loan: { address: getAddress(v.asset.address), symbol: v.asset.symbol ?? null, decimals: v.asset.decimals },
    supplyAssets: supplied,
    borrowAssets: borrowed,
    liquidityAssets: liquidity,
    supplyUsd: v.totalSupplyUsd,
    borrowUsd: v.totalBorrowsUsd,
    liquidityUsd: usdPerToken == null ? null : (Number(liquidity) / 10 ** v.asset.decimals) * usdPerToken,
    utilization: v.utilization,
    supplyApy: v.supplyApy / 100,
    borrowApy: v.borrowApy / 100,
    data: 'ready',
  }
}

export function useEulerLendingRows(chainIds: number[]): ProtocolRows {
  const wanted = useMemo(() => chainIds.filter((id) => EULER_CHAINS.includes(id)), [chainIds])
  const combine = useCallback((results: { data?: Awaited<ReturnType<typeof fetchEulerVaults>>; isPending: boolean; isError: boolean; error: Error | null; fetchStatus: string }[]) => ({
    rows: results.flatMap((r) => (r.data?.rows ?? []).filter((v) => v.visibility?.explorableBorrow).map(eulerVaultRow)),
    isLoading: results.some((r) => r.isPending && r.fetchStatus !== 'idle'),
    settling: results.some((r) => r.isPending && r.fetchStatus !== 'idle'),
    failed: wanted.filter((_, i) => results[i]?.isError || results[i]?.data?.partial),
    error: results.length > 0 && results.every((r) => r.isError) ? results[0]!.error : null,
  }), [wanted])
  const queries = useQueries({
    queries: wanted.map((chainId) => ({
      queryKey: ['euler', 'vaults', chainId],
      queryFn: ({ signal }: { signal: AbortSignal }) => fetchEulerVaults(chainId, signal),
      staleTime: 60_000,
      retry: 1,
    })),
    combine,
  })
  const client = useQueryClient()
  return {
    protocol: 'euler',
    rows: queries.rows,
    isLoading: queries.isLoading,
    settling: queries.settling,
    error: queries.error,
    incomplete: queries.failed.map((chainId) => ({ chainId, rows: 0 })),
    retry: (ids) => ids.forEach((chainId) => void client.refetchQueries({ queryKey: ['euler', 'vaults', chainId] })),
  }
}
