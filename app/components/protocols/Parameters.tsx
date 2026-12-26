import { useQuery } from '@tanstack/react-query'
import { formatUnits, getAddress, maxUint256, parseAbi, zeroAddress } from 'viem'
import { useConfig } from 'wagmi'
import { readContract, readContracts } from 'wagmi/actions'
import { z } from 'zod'
import { Param } from '@/components/blue/MarketInsights'
import { AddressLink, chainName } from '@/components/data/display'
import { Button } from '@/components/ui/button'
import { Skeleton } from '@/components/ui/skeleton'
import { fmt } from '@/lib/format'
import { EULER_API } from '@/lib/protocols/euler'
import { MOOLAH } from '@/lib/protocols/lista'
import { address, uint } from '@/lib/protocols/parse'
import { moolahAbi } from '@/lib/protocols/positions/lista'
import { aaveDataProviderAbi, SPARKLEND } from '@/lib/protocols/spark'
import { protocols, type LendingRow, type ProtocolId } from '@/lib/protocols/types'

export function ReadFailure({ protocol, chainId, retry }: { protocol: ProtocolId; chainId: number; retry: () => void }) {
  return <div className="flex items-center gap-2 py-2 text-xs text-warning">
    {protocols[protocol].name} on {chainName(chainId)} · data unavailable
    <Button variant="outline" size="sm" className="h-6 text-xs" onClick={retry}>Retry</Button>
  </div>
}

const cap = (raw: bigint, decimals: number, symbol?: string | null) =>
  raw === 0n ? 'Uncapped' : `${formatUnits(raw, decimals)} ${symbol ?? ''}`

function AaveParams({ row }: { row: LendingRow }) {
  const r = row.aave!
  const s = r.supplyInfo
  const b = r.borrowInfo
  const isolation = r.isolationModeConfig
  const supply = s.supplyCap.amount
  const borrow = b?.borrowCap.amount
  return <>
    <Param label="Supply cap" value={cap(BigInt(supply.raw), supply.decimals, row.loan?.symbol)} />
    <Param label="Borrow cap" value={borrow ? cap(BigInt(borrow.raw), borrow.decimals, row.loan?.symbol) : 'N/A'} />
    <Param label="Reserve factor" value={b ? fmt.pct(Number(b.reserveFactor.value)) : 'N/A'} />
    <Param label="Liquidation bonus" value={fmt.pct(Number(s.liquidationBonus.value))} />
    <Param label="Isolation mode" value={isolation?.canBeCollateral ? 'Isolated collateral' : isolation?.canBeBorrowed ? 'Borrowable in isolation' : 'No'} />
    <Param label="Debt ceiling" value={isolation ? fmt.usdExact(Number(isolation.debtCeiling.usd)) : 'N/A'} />
    <Param label="Oracle" value={<AddressLink chainId={row.chainId} address={r.usdOracleAddress} />} />
    <Param label="IRM" value={<AddressLink chainId={row.chainId} address={r.interestRateStrategyAddress} />} />
    {b && <>
      <Param label="Base variable rate" value={fmt.pct(Number(b.baseVariableBorrowRate.value))} />
      <Param label="Optimal utilization" value={fmt.pct(Number(b.optimalUsageRate.value))} />
      <Param label="Variable slopes 1 / 2" value={`${fmt.pct(Number(b.variableRateSlope1.value))} / ${fmt.pct(Number(b.variableRateSlope2.value))}`} />
    </>}
    {r.incentives.map((reward, i) => <Param key={`incentive-${i}`} label={reward.__typename.startsWith('Borrow') ? 'Borrow incentive' : 'Supply incentive'}
      value={'name' in reward && reward.name ? `${reward.name}${'multiplier' in reward && reward.multiplier != null ? ` · ${reward.multiplier}×` : ''}` : reward.__typename} />)}
    {!r.eModeInfo.length && <Param label="E-mode" value="None" />}
    {r.eModeInfo.map((e) => <Param key={e.categoryId} label={`E-mode #${e.categoryId} · ${e.label}`}
      value={[e.canBeCollateral && `Collateral · LTV ${fmt.limit(Number(e.maxLTV.value))} · LT ${fmt.limit(Number(e.liquidationThreshold.value))}`, e.canBeBorrowed && 'Borrow'].filter(Boolean).join(' / ') || 'Disabled'} />)}
  </>
}

const sparkAbi = parseAbi([
  'function getDebtCeiling(address) view returns (uint256)',
  'function getReserveEModeCategory(address) view returns (uint256)',
  'function getInterestRateStrategyAddress(address) view returns (address)',
  'function getEModeCategoryData(uint8) view returns ((uint16 ltv,uint16 threshold,uint16 bonus,address source,string label))',
  'function getBaseVariableBorrowRate() view returns (uint256)',
  'function getVariableRateSlope1() view returns (uint256)',
  'function getVariableRateSlope2() view returns (uint256)',
  'function OPTIMAL_USAGE_RATIO() view returns (uint256)',
])

function SparkParams({ row }: { row: LendingRow }) {
  const { chainId } = row
  const config = useConfig()
  const query = useQuery({
    queryKey: ['spark', 'parameters', row.key],
    queryFn: async () => {
      const { pool, dataProvider, oracle } = SPARKLEND[chainId]!
      const base = { chainId, address: dataProvider, args: [getAddress(row.key.split(':')[3]!)] as const }
      const [limits, settings, ceiling, category, strategy] = await readContracts(config, { allowFailure: false, contracts: [
        { ...base, abi: aaveDataProviderAbi, functionName: 'getReserveCaps' },
        { ...base, abi: aaveDataProviderAbi, functionName: 'getReserveConfigurationData' },
        { ...base, abi: sparkAbi, functionName: 'getDebtCeiling' },
        { ...base, abi: sparkAbi, functionName: 'getReserveEModeCategory' },
        { ...base, abi: sparkAbi, functionName: 'getInterestRateStrategyAddress' },
      ] })
      const irm = { chainId, address: strategy, abi: sparkAbi }
      const rates = await readContracts(config, { contracts: [
        { ...irm, functionName: 'getBaseVariableBorrowRate' },
        { ...irm, functionName: 'OPTIMAL_USAGE_RATIO' },
        { ...irm, functionName: 'getVariableRateSlope1' },
        { ...irm, functionName: 'getVariableRateSlope2' },
      ] })
      const mode = category ? await readContract(config, { chainId, address: pool, abi: sparkAbi, functionName: 'getEModeCategoryData', args: [Number(category)] }) : undefined
      return { limits, settings, ceiling, category, strategy, rates, mode, oracle }
    },
    staleTime: 60_000, retry: 1,
  })
  if (query.isPending) return <Skeleton className="h-32" />
  if (query.isError) return <ReadFailure {...row} retry={query.refetch} />
  const { limits, settings, ceiling, category, strategy, rates, mode, oracle } = query.data
  // Caps are whole tokens, debt ceiling is USD cents, bonus includes par (10000), and IRM rates are rays.
  const ray = (i: number) => rates[i]?.result == null ? 'Unknown' : fmt.pct(Number(formatUnits(rates[i]!.result!, 27)))
  return <>
    <Param label="Supply cap" value={cap(limits[1], 0, row.loan?.symbol)} />
    <Param label="Borrow cap" value={cap(limits[0], 0, row.loan?.symbol)} />
    <Param label="E-mode" value={mode ? `#${category} · ${mode.label} · LTV ${fmt.limit(mode.ltv / 10000)} · LT ${fmt.limit(mode.threshold / 10000)}` : 'None'} />
    <Param label="Isolation mode" value={ceiling ? 'Isolated collateral' : row.flags?.includes('Borrowable in isolation') ? 'Borrowable in isolation' : 'No'} />
    <Param label="Debt ceiling" value={ceiling ? fmt.usdExact(Number(ceiling) / 100) : 'N/A'} />
    <Param label="Reserve factor" value={fmt.pct(Number(settings[4]) / 10000)} />
    <Param label="Liquidation bonus" value={settings[3] ? fmt.pct(Number(settings[3] - 10000n) / 10000) : 'N/A'} />
    <Param label="Oracle" value={<AddressLink chainId={chainId} address={oracle} />} />
    <Param label="IRM" value={<AddressLink chainId={chainId} address={strategy} />} />
    <Param label="Base variable rate" value={ray(0)} />
    <Param label="Optimal utilization" value={ray(1)} />
    <Param label="Variable slopes 1 / 2" value={`${ray(2)} / ${ray(3)}`} />
    {rates.some((r) => r.status === 'failure') && <ReadFailure {...row} retry={query.refetch} />}
  </>
}

// https://docs.bsc.lista.org/for-developer/services/lending-api/market and the zone enum at https://lista.org/lending/borrow
const zones: Record<number, string> = { 0: 'Classic', 1: 'Alpha', 2: 'lisUSD CDP', 3: 'Smart Lending', 4: 'Aster', 5: 'bStocks', 6: 'V3 smart collateral' }
function ListaParams({ row }: { row: LendingRow }) {
  const { chainId } = row
  const p = row.lista!
  const config = useConfig()
  const floor = useQuery({
    queryKey: ['lista', 'min-loan', row.key],
    queryFn: () => readContract(config, { chainId, address: MOOLAH[chainId]!.moolah, abi: moolahAbi, functionName: 'minLoan',
      args: [{ loanToken: getAddress(p.loanToken), collateralToken: getAddress(p.collateralToken), oracle: getAddress(p.oracle), irm: getAddress(p.irm), lltv: BigInt(p.lltv) }],
    }),
    staleTime: 60_000, retry: 1,
  })
  return <>
    <div className="flex flex-wrap items-center justify-between gap-2 border-b border-dashed py-1.5 text-xs">
      <span className="text-muted-foreground">Market ID</span><span className="break-all font-mono">{p.id}</span>
    </div>
    <Param label="Oracle" value={<AddressLink chainId={chainId} address={p.oracle} />} />
    <Param label="IRM" value={<AddressLink chainId={chainId} address={p.irm} />} />
    <Param label="Fee" value={p.fee == null ? 'Unknown' : fmt.wadPct(BigInt(p.fee))} />
    {p.terms && <>
      <Param label="Borrowing" value="Fixed term · supply yield unconfirmed" />
      {!p.terms.length && <Param label="Term quotes" value="Unavailable" />}
      {p.terms.map((t) => <Param key={t.id} label={`${t.days} days · borrow APR`} value={fmt.pct(t.apr)} />)}
    </>}
    {p.rewards?.map((r, i) => <Param key={i} label="Points" value={`${r.name} · ${r.points}`} />)}
    {p.borrowEmissionDetail?.map((r, i) => <Param key={i} label="Borrow reward APY" value={`${r.symbol} · ${fmt.pct(r.apy)}`} />)}
    <Param label="Zone" value={p.zone == null ? 'Unknown' : `${p.zone} · ${zones[p.zone] ?? 'Unclassified'}`} />
    <Param label="Loan floor" value={floor.isPending ? 'Loading…' : floor.isError || !row.loan ? 'Unknown' : `${formatUnits(floor.data, row.loan.decimals)} ${row.loan.symbol}`} />
    {floor.isError && <ReadFailure {...row} retry={floor.refetch} />}
  </>
}

const evk = z.object({ data: z.object({
  governor: address.nullable(), interestRateModel: z.object({ address }).nullable(),
  supplyCap: uint, borrowCap: uint, oracle: z.object({ oracle: address }).nullable(),
}) })
export function EulerParams({ chainId, vault, decimals, symbol }: { chainId: number; vault: string; decimals: number; symbol: string | null }) {
  const query = useQuery({
    queryKey: ['euler', 'evk', chainId, vault],
    queryFn: async ({ signal }) => {
      const response = await fetch(`${EULER_API}/evk/vaults/${chainId}/${vault}`, { signal })
      if (!response.ok) throw new Error(`Euler API ${response.status}`)
      return evk.parse(await response.json()).data
    },
    staleTime: 60_000, retry: 1,
  })
  if (query.isPending) return <Skeleton className="h-24" />
  if (query.isError) return <ReadFailure protocol="euler" chainId={chainId} retry={query.refetch} />
  const v = query.data
  // V3 expands EVK's unlimited cap sentinel to uint256.max. Zero addresses denote absent components.
  const limit = (raw: string) => BigInt(raw) === maxUint256 ? 'Uncapped' : `${formatUnits(BigInt(raw), decimals)} ${symbol ?? ''}`
  const link = (address?: string | null) => address && address !== zeroAddress ? <AddressLink chainId={chainId} address={address} /> : 'N/A'
  return <>
    <Param label="Governor" value={link(v.governor)} />
    <Param label="IRM" value={link(v.interestRateModel?.address)} />
    <Param label="Oracle" value={link(v.oracle?.oracle)} />
    <Param label="Supply cap" value={limit(v.supplyCap)} />
    <Param label="Borrow cap" value={limit(v.borrowCap)} />
  </>
}

function SmartRates({ row, side }: { row: LendingRow; side: 'supply' | 'borrow' }) {
  const v = row.fluid!
  const { liquidity, vault, dex } = v[`${side}Rate`]
  const { token0, token1 } = v[`${side}Token`]
  const rate = (bp?: number) => fmt.pct(bp == null ? undefined : bp / 10000)
  return <>
    <Param label={`Smart ${side} · liquidity`} value={`${token0.symbol} ${rate(liquidity?.token0)} / ${token1?.symbol} ${rate(liquidity?.token1)}`} />
    <Param label={`Smart ${side} · DEX trading APR`} value={rate(dex?.trading)} />
    <Param label={`Smart ${side} · vault adjustment`} value={vault.rate === 0 ? 'None' : rate(vault.rate)} />
  </>
}

export function ProtocolParams({ row }: { row: LendingRow }) {
  if (row.data === 'loading') return <Skeleton className="h-24" />
  if (row.aave) return <AaveParams row={row} />
  if (row.protocol === 'spark') return <SparkParams row={row} />
  if (row.lista) return <ListaParams row={row} />
  if (row.protocol === 'euler' && row.loan) return <EulerParams chainId={row.chainId} vault={row.key.split(':')[2]!} {...row.loan} />
  const v = row.fluid
  const loan = row.loan
  if (!v || !loan) return null
  const debt = (raw: string) => `${formatUnits(BigInt(raw), loan.decimals)} ${loan.symbol}`
  return <>
    <Param label="Vault type" value={`T${v.type} · ${({ 1: 'Standard', 2: 'Smart collateral', 3: 'Smart debt', 4: 'Smart collateral and debt' })[v.type]}`} />
    <Param label="Collateral factor" value={fmt.limit(v.collateralFactor / 10000)} />
    <Param label="Liquidation threshold" value={fmt.limit(v.liquidationThreshold / 10000)} />
    <Param label="Liquidation max limit" value={fmt.limit(v.liquidationMaxLimit / 10000)} />
    <Param label="Liquidation penalty" value={fmt.pct(v.liquidationPenalty / 10000)} />
    <Param label="Withdrawal gap" value={fmt.pct(v.withdrawalGap / 10000)} />
    <Param label="Borrow limit" value={debt(v.borrowLimit)} />
    <Param label="Minimum borrowing" value={debt(v.minimumBorrowing)} />
    <Param label="Collateral supply rate" value={fmt.pct(row.supplyApy)} />
    <Param label="Borrow rate" value={fmt.pct(row.borrowApy)} />
    {row.supplyApy == null && <SmartRates row={row} side="supply" />}
    {row.borrowApy == null && <SmartRates row={row} side="borrow" />}
    {v.type !== '1' && <p className="py-2 text-xs text-muted-foreground">Smart-side totals are unavailable. Fluid reports token rates, trading APR and vault adjustments separately, without a verified combined rate.</p>}
    {v.rewards?.map((r, i) => <Param key={i} label={`Reward · ${r.type}`} value={`${r.token.symbol} · ${fmt.pct(r.rate / 10000)}`} />)}
    {v.oracle && <Param label="Oracle" value={<AddressLink chainId={row.chainId} address={v.oracle} />} />}
  </>
}
