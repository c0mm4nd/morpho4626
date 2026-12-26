import { useQueries, useQueryClient } from '@tanstack/react-query'
import type { Address } from 'viem'
import { useConfig } from 'wagmi'
import { summarizeOther, type Discovery, type PositionSource } from '@/lib/dashboard/other'
import { isFirstLoad } from '@/lib/query'
import { AAVE_CHAINS } from '../aave'
import { loadLista } from '../earn'
import { SPARK_SAVINGS } from '../savings'
import { EULER_CHAINS } from '../euler'
import { FLUID_CHAINS } from '../fluid'
import { MOOLAH } from '../lista'
import { SPARKLEND } from '../spark'
import { eulerPositions } from './euler'
import { fluidDeposits, fluidPositions } from './fluid'
import { listaPositions } from './lista'
import { aavePositions, sparkPositions } from './pools'
import { deposits, type Context } from './shared'

type Source = PositionSource & { load: (ctx: Context) => Promise<Discovery> }
function sources(protocol: Source['protocol'], ids: number[], kind: Source['kind'], load: Source['load']): Source[] {
  return ids.map((chainId) => ({ protocol, chainId, kind, load }))
}
const all = [
  ...sources('aave', AAVE_CHAINS, 'both', aavePositions),
  ...sources('spark', Object.keys(SPARKLEND).map(Number), 'markets', sparkPositions),
  ...sources('spark', Object.keys(SPARK_SAVINGS).map(Number), 'deposits', (ctx) => deposits(ctx, 'spark', SPARK_SAVINGS[ctx.chainId]!)),
  ...sources('lista', Object.keys(MOOLAH).map(Number), 'markets', listaPositions),
  ...sources('lista', Object.keys(MOOLAH).map(Number), 'deposits', async (ctx) => {
    const { rows, partial } = await ctx.client.fetchQuery({
      queryKey: ['earn', 'lista', ctx.chainId], queryFn: ({ signal }) => loadLista(ctx.chainId, signal), staleTime: 60_000,
    })
    const result = await deposits(ctx, 'lista', rows)
    return { ...result, partial: partial || result.partial }
  }),
  ...sources('fluid', FLUID_CHAINS, 'markets', fluidPositions),
  ...sources('fluid', FLUID_CHAINS, 'deposits', fluidDeposits),
  ...sources('euler', EULER_CHAINS, 'both', eulerPositions),
]

export function useOtherPositions(user?: Address, chains?: number[], kind?: 'markets' | 'deposits') {
  const config = useConfig()
  const client = useQueryClient()
  const wanted = !user ? [] : all.filter((s) => (!chains || chains.includes(s.chainId)) && (!kind || s.kind === 'both' || s.kind === kind))
  const results = useQueries({
    queries: wanted.map(({ protocol, chainId, kind, load }) => ({
      queryKey: ['protocol-positions', user, protocol, chainId, kind],
      queryFn: ({ signal }: { signal: AbortSignal }) => load({ chainId, user: user!, client, config, signal }),
      staleTime: 30_000, retry: 1,
    })),
  })
  const summary = summarizeOther(results.map((q, i) => ({
    ...wanted[i]!, data: q.data, pending: isFirstLoad(q) || q.fetchStatus === 'paused', failed: q.isError,
  })))
  function retry(i: number) {
    const { protocol, chainId, kind } = wanted[i]!
    // A successful HTTP response can still contain missing rows. Refresh the discovery cache as well.
    const key = protocol === 'euler' ? ['euler', 'account', user]
      : protocol === 'lista' ? kind === 'deposits' ? ['earn', 'lista', chainId] : ['lista', 'listed', chainId]
      : protocol === 'fluid' ? ['fluid', 'vaults', chainId] : ['aave', 'markets', chainId]
    if (protocol !== 'spark') void client.invalidateQueries({ queryKey: key, refetchType: 'none' })
    if (protocol === 'euler') {
      // A malformed shared page affects every chain. A single Retry must refresh them together.
      void client.refetchQueries({ queryKey: ['protocol-positions', user, 'euler'], type: 'active' })
    } else void results[i]?.refetch()
  }
  return { ...summary, retry }
}
