import { useQueries, useQueryClient } from '@tanstack/react-query'
import { useCallback, useMemo } from 'react'
import { getAddress } from 'viem'
import { z } from 'zod'
import { parseEach } from './parse'
import type { LendingRow, ProtocolRows } from './types'

export const FLUID_API = 'https://api.fluid.instadapp.io'
/** Chains with Fluid vaults that the console supports. */
export const FLUID_CHAINS = [1, 10, 56, 137, 8453, 42161]
const NATIVE = '0xeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeee'

const num = z.union([z.string(), z.number()]).transform(Number)
const token = z.object({ address: z.string(), symbol: z.string(), decimals: z.number(), price: num.optional().nullable(), logoUrl: z.string().nullable().optional() })
const vaultSchema = z.object({
  id: z.string(),
  type: z.string(),
  address: z.string(),
  // token1 is only meaningful for smart (DEX) vaults and is partially filled otherwise.
  supplyToken: z.object({ token0: token, token1: z.unknown().optional() }),
  borrowToken: z.object({ token0: token, token1: z.unknown().optional() }),
  totalSupply: z.string(),
  totalBorrow: z.string(),
  /** Basis points of 1e4 (8500 = 85%). */
  collateralFactor: num,
  liquidationThreshold: num,
  /** Rates in hundredths of a percent per year (195 = 1.95%). */
  supplyRate: z.object({ vault: z.object({ rate: num }) }),
  borrowRate: z.object({ vault: z.object({ rate: num }) }),
  borrowable: z.string().optional(),
  minimumBorrowing: z.unknown().optional(),
})
export type FluidVault = z.infer<typeof vaultSchema>

export async function fetchFluidVaults(chainId: number, signal?: AbortSignal) {
  const response = await fetch(`${FLUID_API}/v2/borrowing/${chainId}/vaults`, { signal, headers: { accept: 'application/json' } })
  if (!response.ok) throw new Error(`Fluid API ${response.status} on chain ${chainId}`)
  const body = await response.json() as unknown
  const list = Array.isArray(body) ? body : (body as { data?: unknown }).data
  return parseEach(vaultSchema, list)
}

const ref = (t: z.infer<typeof token>) => {
  const native = t.address.toLowerCase() === NATIVE
  return { address: native ? NATIVE : getAddress(t.address), symbol: t.symbol, decimals: t.decimals, logo: t.logoUrl ?? undefined }
}
const amount = (raw: string) => {
  try {
    return BigInt(raw)
  } catch {
    return undefined
  }
}

export function fluidVaultRow(chainId: number, v: FluidVault): LendingRow {
  const collateral = v.supplyToken.token0
  const loan = v.borrowToken.token0
  const borrowed = amount(v.totalBorrow)
  const borrowable = v.borrowable ? amount(v.borrowable) : undefined
  const usd = (value: bigint | undefined, t: z.infer<typeof token>) =>
    value == null || t.price == null ? null : (Number(value) / 10 ** t.decimals) * t.price
  return {
    protocol: 'fluid',
    chainId,
    key: `fluid:${chainId}:${v.address.toLowerCase()}`,
    href: `/lend/fluid/${chainId}/${v.address}`,
    kind: 'isolated',
    venue: `Vault #${v.id}`,
    idLabel: `Vault #${v.id}`,
    loan: ref(loan),
    collateral: ref(collateral),
    maxLtv: v.collateralFactor / 10_000,
    lltv: v.liquidationThreshold / 10_000,
    borrowAssets: borrowed,
    liquidityAssets: borrowable,
    // Fluid vaults borrow from the shared Liquidity layer: there is no per-vault lender supply (lenders use fTokens).
    supplyUsd: null,
    borrowUsd: usd(borrowed, loan),
    liquidityUsd: usd(borrowable, loan),
    borrowApy: v.borrowRate.vault.rate / 10_000,
    data: 'ready',
  }
}

/** Fluid T1 vaults (one collateral → one debt token) as unified rows; smart (DEX) vaults are not listed yet. */
export function useFluidLendingRows(chainIds: number[]): ProtocolRows {
  const wanted = useMemo(() => chainIds.filter((id) => FLUID_CHAINS.includes(id)), [chainIds])
  const combine = useCallback((results: { data?: FluidVault[]; isPending: boolean; isError: boolean; error: Error | null; fetchStatus: string }[]) => ({
    rows: results.flatMap((r, i) => (r.data ?? []).filter((v) => v.type === '1').map((v) => fluidVaultRow(wanted[i]!, v))),
    isLoading: results.some((r) => r.isPending && r.fetchStatus !== 'idle') && results.every((r) => !r.data),
    settling: results.some((r) => r.isPending && r.fetchStatus !== 'idle'),
    failed: wanted.filter((_, i) => results[i]?.isError && !results[i]?.data),
    error: results.length > 0 && results.every((r) => r.isError) ? results[0]!.error : null,
  }), [wanted])
  const queries = useQueries({
    queries: wanted.map((chainId) => ({
      queryKey: ['fluid', 'vaults', chainId],
      queryFn: ({ signal }: { signal: AbortSignal }) => fetchFluidVaults(chainId, signal),
      staleTime: 60_000,
      retry: 1,
    })),
    combine,
  })
  const client = useQueryClient()
  return {
    protocol: 'fluid',
    rows: queries.rows,
    isLoading: queries.isLoading,
    settling: queries.settling,
    error: queries.error,
    incomplete: queries.failed.map((chainId) => ({ chainId, rows: 0 })),
    retry: (ids) => ids.forEach((chainId) => void client.refetchQueries({ queryKey: ['fluid', 'vaults', chainId] })),
  }
}
