import { useQueries, useQueryClient } from '@tanstack/react-query'
import { useCallback, useMemo } from 'react'
import { getAddress } from 'viem'
import { z } from 'zod'
import { address as addr, decimals, numeric as num, parseEach, uint } from './parse'
import type { LendingRow, ProtocolRows } from './types'

export const FLUID_API = 'https://api.fluid.instadapp.io'
/** No VaultResolver on OP. The lending API also rejects chain 10. */
export const FLUID_CHAINS = [1, 56, 137, 8453, 9745, 42161]
const NATIVE = '0xeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeee'

const token = z.object({ address: addr, symbol: z.string(), decimals, price: num.optional().nullable(), logoUrl: z.string().nullable().optional() })
const pair = z.object({ token0: token, token1: token.optional().catch(undefined) })
const dex = z.object({ address: addr, token0PerShare: uint, token1PerShare: uint })
// Smart sides expose separate components in hundredths of a percentage point.
// https://github.com/Instadapp/fluid-contracts-public/blob/main/contracts/periphery/resolvers/vault/structs.sol#L44-L58
const rate = z.object({
  vault: z.object({ rate: num }),
  liquidity: z.object({ token0: num, token1: num }).optional(),
  dex: z.object({ trading: num }).optional(),
})
const vaultSchema = z.object({
  id: z.string(),
  type: z.enum(['1', '2', '3', '4']),
  address: addr,
  // token1 is only meaningful for smart (DEX) vaults and is partially filled otherwise.
  supplyToken: pair,
  borrowToken: pair,
  supplyDexData: dex.optional(),
  borrowDexData: dex.optional(),
  rewards: z.array(z.object({ type: z.string(), token: z.object({ symbol: z.string() }), rate: num })).optional(),
  totalSupply: uint,
  totalBorrow: uint,
  /** Basis points of 1e4 (8500 = 85%). */
  collateralFactor: num.pipe(z.number().int().min(0).max(10000)),
  liquidationThreshold: num.pipe(z.number().int().min(0).max(10000)),
  /** Rates in hundredths of a percent per year (195 = 1.95%). */
  supplyRate: rate,
  borrowRate: rate,
  borrowable: uint.optional(),
  liquidationMaxLimit: num,
  liquidationPenalty: num,
  withdrawalGap: num,
  // Limits and minimums are raw debt token units. The liquidation oracle quotes raw debt per raw collateral × 1e27.
  borrowLimit: uint,
  minimumBorrowing: uint,
  oraclePriceLiquidate: uint.optional(),
  oracle: addr.optional(),
}).refine((v) =>
  (!(v.type === '2' || v.type === '4') || (v.supplyToken.token1 && v.supplyDexData)) &&
  (!(v.type === '3' || v.type === '4') || (v.borrowToken.token1 && v.borrowDexData)))
export type FluidVault = z.infer<typeof vaultSchema>

export async function fetchFluidVaults(chainId: number, signal?: AbortSignal) {
  const response = await fetch(`${FLUID_API}/v2/borrowing/${chainId}/vaults`, { signal, headers: { accept: 'application/json' } })
  if (!response.ok) throw new Error(`Fluid API ${response.status} on chain ${chainId}`)
  const body = await response.json() as unknown
  const list = Array.isArray(body) ? body : (body as { data?: unknown }).data
  const rows = parseEach(vaultSchema, list)
  return { rows, partial: Array.isArray(list) && rows.length !== list.length }
}

const ref = (t: z.infer<typeof token>) => {
  const native = t.address.toLowerCase() === NATIVE
  return { address: native ? NATIVE : getAddress(t.address), symbol: t.symbol, decimals: t.decimals, logo: t.logoUrl ?? undefined }
}
// Smart sides are 18-decimal DEX shares. Each tokenNPerShare is a raw amount per whole share.
export function fluidSide(v: FluidVault, supply: boolean) {
  const { token0, token1 } = supply ? v.supplyToken : v.borrowToken
  const smart = v.type === '4' || v.type === (supply ? '2' : '3')
  const pool = supply ? v.supplyDexData : v.borrowDexData
  if (!smart || !pool || !token1) return { ...ref(token0), price: token0.price }
  const price = token0.price == null || token1.price == null ? null
    : Number(pool.token0PerShare) / 10 ** token0.decimals * token0.price
      + Number(pool.token1PerShare) / 10 ** token1.decimals * token1.price
  return { address: getAddress(pool.address), symbol: `${token0.symbol}+${token1.symbol} shares`, decimals: 18, price }
}

export function fluidHealth(supply: bigint, borrow: bigint, oraclePrice: bigint, threshold: number) {
  // Raw oracle price × 1e27, LT × 1e4. Keep a WAD and round down.
  if (borrow <= 0n || oraclePrice <= 0n) return undefined
  return supply * oraclePrice * BigInt(threshold) / (borrow * 10n ** 13n)
}

export function fluidVaultRow(chainId: number, v: FluidVault): LendingRow {
  const collateral = fluidSide(v, true)
  const loan = fluidSide(v, false)
  const borrowed = BigInt(v.totalBorrow)
  const borrowable = v.borrowable ? BigInt(v.borrowable) : undefined
  const usd = (value: bigint | undefined, t: z.infer<typeof token>) =>
    value == null || t.price == null ? null : (Number(value) / 10 ** t.decimals) * t.price
  return {
    protocol: 'fluid',
    fluid: v,
    chainId,
    key: `fluid:${chainId}:${v.address.toLowerCase()}`,
    href: `/lend/fluid/${chainId}/${v.address}`,
    kind: 'isolated',
    venue: `Vault #${v.id}`,
    idLabel: `Vault #${v.id}`,
    loan, collateral,
    flags: v.type === '1' ? undefined : [`T${v.type} · DEX`],
    maxLtv: v.collateralFactor / 10_000,
    lltvWad: BigInt(v.liquidationThreshold) * 10n ** 14n,
    lltv: v.liquidationThreshold / 10_000,
    borrowAssets: borrowed,
    liquidityAssets: borrowable,
    // Fluid vaults borrow from the shared Liquidity layer: there is no per-vault lender supply (lenders use fTokens).
    supplyUsd: null,
    borrowUsd: usd(borrowed, loan),
    liquidityUsd: usd(borrowable, loan),
    supplyApy: v.type === '2' || v.type === '4' ? undefined : v.supplyRate.vault.rate / 10_000,
    borrowApy: v.type === '3' || v.type === '4' ? undefined : v.borrowRate.vault.rate / 10_000,
    data: 'ready',
  }
}

/** Fluid T1–T4 vaults from the borrowing API. */
export function useFluidLendingRows(chainIds: number[]): ProtocolRows {
  const wanted = useMemo(() => chainIds.filter((id) => FLUID_CHAINS.includes(id)), [chainIds])
  const combine = useCallback((results: { data?: Awaited<ReturnType<typeof fetchFluidVaults>>; isPending: boolean; isError: boolean; error: Error | null; fetchStatus: string }[]) => ({
    rows: results.flatMap((r, i) => (r.data?.rows ?? []).map((v) => fluidVaultRow(wanted[i]!, v))),
    isLoading: results.some((r) => r.isPending && r.fetchStatus !== 'idle'),
    settling: results.some((r) => r.isPending && r.fetchStatus !== 'idle'),
    failed: wanted.filter((_, i) => results[i]?.isError || results[i]?.data?.partial),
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
