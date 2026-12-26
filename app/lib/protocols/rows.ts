import { useMemo } from 'react'
import { useAaveLendingRows } from './aave'
import { useEulerLendingRows } from './euler'
import { useFluidLendingRows } from './fluid'
import { useListaLendingRows } from './lista'
import { useMorphoLendingRows } from './morpho'
import { useSparkLendingRows } from './spark'
import type { LendingRow, ProtocolId, ProtocolRows } from './types'

const none: number[] = []

/**
 * Every protocol's borrow-side rows for the chosen chains. Each adapter loads independently: one protocol's
 * outage or slowness never blanks the others, and is reported per protocol.
 */
export function useLendingRows(chainIds: number[], only?: ProtocolId) {
  const forProtocol = (id: ProtocolId) => !only || only === id ? chainIds : none
  const morpho = useMorphoLendingRows(forProtocol('morpho'))
  const aave = useAaveLendingRows(forProtocol('aave'))
  const spark = useSparkLendingRows(forProtocol('spark'))
  const lista = useListaLendingRows(forProtocol('lista'))
  const fluid = useFluidLendingRows(forProtocol('fluid'))
  const euler = useEulerLendingRows(forProtocol('euler'))
  const all: ProtocolRows[] = [morpho, aave, spark, lista, fluid, euler]
  const rows = useMemo<LendingRow[]>(
    () => [morpho.rows, aave.rows, spark.rows, lista.rows, fluid.rows, euler.rows].flat(),
    [morpho.rows, aave.rows, spark.rows, lista.rows, fluid.rows, euler.rows],
  )
  const loading = all.filter((p) => p.isLoading).map((p) => p.protocol)
  const failed = all.filter((p) => p.error && p.rows.length === 0 && !p.incomplete.length).map((p) => ({ protocol: p.protocol, error: p.error! }))
  /** A protocol that loaded on some chains but not others (e.g. one chain's API returns 500). */
  const partial = all.filter((p) => p.protocol !== 'morpho' && p.incomplete.length > 0)
    .map((p) => ({ protocol: p.protocol, chainIds: p.incomplete.map((c) => c.chainId) }))
  return {
    rows,
    /** Nothing at all to show yet. */
    isLoading: rows.length === 0 && loading.length > 0,
    /** Protocols still loading: an empty filter result is not final. */
    loadingProtocols: loading as ProtocolId[],
    settling: loading.length > 0 || all.some((p) => p.settling),
    failed,
    partial,
    incomplete: morpho.incomplete,
    retry: (protocol: ProtocolId, ids: number[]) => all.find((p) => p.protocol === protocol)?.retry(ids),
    retryMorpho: morpho.retry,
    listingIncomplete: morpho.listingIncomplete,
    rewardsError: morpho.rewardsError,
    rewardsPartial: morpho.rewardsPartial,
  }
}
