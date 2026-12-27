import { ProtocolBadge } from '@/components/protocols/ProtocolBadge'
import { ChainBadge } from '@/components/filters/NetworkSelect'
import { hasMorpho, morphoAddresses } from '@/lib/chains'
import { borrowApyOf, supplyApyOf } from '@/lib/blue/accrual'
import { RewardBadge, RewardList } from '@/components/rewards/RewardBadge'
import { useMerklRewards } from '@/lib/merkl/hooks'
import { useParams } from 'react-router'
import { MorphoUnavailable, UnsupportedChain } from '@/components/layout/UnsupportedChain'
import { isSupportedChain } from '@/lib/wagmi'
import { isHex, zeroAddress, type Hex } from 'viem'
import { formatPrice, MarketActionPanel, positionRows } from '@/components/blue/MarketActionPanel'
import {
  AddressLink, Apy, PageHeader, Section, Stat, StatGrid, TokenLabel, TokenPair, Utilization,
} from '@/components/data/display'
import { MarketApyAverages, MarketHistory, MarketIrm, MarketOracle, MarketRisk, Param } from '@/components/blue/MarketInsights'
import { Preview } from '@/components/tx/Preview'
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs'
import { Alert, AlertDescription } from '@/components/ui/alert'
import { Badge } from '@/components/ui/badge'
import { Card, CardContent } from '@/components/ui/card'
import { Skeleton } from '@/components/ui/skeleton'
import { useMarketDetail } from '@/lib/blue/useMarketDetail'
import { fmt, oraclePrice, toUsd } from '@/lib/format'

export function MarketDetail() {
  const chainId = Number(useParams().chainId)
  if (!isSupportedChain(chainId)) return <UnsupportedChain chainId={chainId} />
  return hasMorpho(chainId) ? <MarketDetailView chainId={chainId} /> : <MorphoUnavailable chainId={chainId} />
}

function MarketDetailView({ chainId }: { chainId: number }) {
  const params = useParams()
  const marketId = (isHex(params.marketId) ? params.marketId : '0x') as Hex
  const detail = useMarketDetail(chainId, marketId)
  const { market, position, loan, collateral, loanPrice } = detail
  const tokens = { loan, collateral, loanPrice, collateralPrice: detail.collateralPrice }
  const merkl = useMerklRewards()
  const supplyRewards = merkl.market(chainId, marketId, 'supply')
  const borrowCampaigns = [...merkl.market(chainId, marketId, 'borrow').campaigns, ...merkl.market(chainId, marketId, 'collateral').campaigns]
  const borrowRewards = { campaigns: borrowCampaigns, apr: borrowCampaigns.reduce((s, c) => s + c.apr, 0), openApr: borrowCampaigns.filter((c) => !c.restricted).reduce((s, c) => s + c.apr, 0) }
  const allCampaigns = [...supplyRewards.campaigns, ...borrowCampaigns]

  if (detail.error) {
    return <>
      <Alert variant="destructive"><AlertDescription>Could not load market {marketId}. {detail.error.message}</AlertDescription></Alert>
      <MarketActionPanel detail={detail} chainId={chainId} />
    </>
  }

  const usd = (value: bigint | undefined) => fmt.usd(toUsd(value, loan?.decimals, loanPrice))
  const amount = (value: bigint | undefined) => `${fmt.amount(value, loan?.decimals)} ${loan?.symbol ?? ''}`
  const price = oraclePrice(market?.price, loan?.decimals, collateral?.decimals)
  const adaptiveIrm = morphoAddresses(chainId)?.adaptiveCurveIrm

  return (
    <div className="space-y-4">
      <PageHeader
        title={market && market.params.collateralToken === zeroAddress
          ? <TokenLabel token={loan} sub="Idle market · supply only, no collateral or borrowing" />
          : <TokenPair collateral={collateral} loan={loan} />}
        meta={
          <>
            <ProtocolBadge protocol="morpho" /><ChainBadge chainId={chainId} />
            {market && <Badge variant="outline" className="h-5 text-[11px]">LLTV {fmt.limit(market.params.lltv)}</Badge>}
            <AddressLink chainId={chainId} address={marketId} label={`${marketId.slice(0, 10)}…${marketId.slice(-6)}`} className="[&_a]:hidden" />
          </>
        }
      />

      {!market ? <Skeleton className="h-[74px] w-full" /> : (
        <StatGrid>
          <Stat label="Total supply" value={usd(market.totalSupplyAssets)} sub={amount(market.totalSupplyAssets)} />
          <Stat label="Total borrow" value={usd(market.totalBorrowAssets)} sub={amount(market.totalBorrowAssets)} />
          <Stat label="Liquidity" value={usd(market.liquidity)} sub={amount(market.liquidity)} />
          <Stat label="Utilization" value={<Utilization value={market.utilization} />} />
          <Stat label="Supply APY" value={<Apy value={supplyApyOf(market)} className="text-success" />} sub={<RewardBadge rewards={supplyRewards} className="-ml-1" />} hint="Instantaneous rate, compounded, net of market fee" />
          <Stat label="Borrow APY" value={<Apy value={borrowApyOf(market)} />} sub={<RewardBadge rewards={borrowRewards} className="-ml-1" />} hint={market.params.irm === zeroAddress ? 'No interest rate model (idle market: no borrowing)' : 'Instantaneous rate from the market IRM, compounded'} />
        </StatGrid>
      )}

      <div className="grid items-start gap-4 [&>*]:min-w-0 lg:grid-cols-[minmax(0,1fr)_360px]">
        <Tabs defaultValue="overview" className="gap-4">
          <TabsList className="h-8">
            {['overview', 'risk', 'oracle', 'irm'].map((tab) => (
              <TabsTrigger key={tab} value={tab} className="px-3 text-xs capitalize">{tab === 'irm' ? 'Interest rate' : tab}</TabsTrigger>
            ))}
          </TabsList>
          <TabsContent value="overview" className="space-y-4">
            <Section title="Your position">
              <Card className="py-0">
                <CardContent className="p-0">
                  {detail.user ? (
                    <Preview rows={positionRows(detail, position, undefined)} className="border-0" />
                  ) : <p className="p-3 text-xs text-muted-foreground">Connect a wallet to see your position.</p>}
                </CardContent>
              </Card>
            </Section>
            {merkl.partial && !merkl.error && <p className="text-xs text-warning">Merkl campaign data is incomplete.</p>}
            {merkl.error && <p className="text-[11px] text-muted-foreground">Merkl rewards are unavailable right now; this market may have incentives.</p>}
            {allCampaigns.length > 0 && (
              <Section title="Rewards (Merkl)">
                <Card className="py-0"><CardContent className="p-3 text-xs"><RewardList campaigns={allCampaigns} /></CardContent></Card>
              </Section>
            )}
            <MarketHistory chainId={chainId} marketId={marketId} tokens={tokens} tokenFailed={detail.loanTokenFailed} onRetryToken={detail.retryTokens} idle={market?.params.collateralToken === zeroAddress} />
            <MarketApyAverages chainId={chainId} marketId={marketId} />
            <Section title="Market parameters">
              <Card className="py-0">
                <CardContent className="grid gap-x-6 p-3 sm:grid-cols-2">
                  <Param label="Loan token" value={market && <AddressLink chainId={chainId} address={market.params.loanToken} label={loan?.symbol ?? undefined} />} />
                  <Param label="Collateral token" value={market && (market.params.collateralToken === zeroAddress ? 'None (idle market)' : <AddressLink chainId={chainId} address={market.params.collateralToken} label={collateral?.symbol ?? undefined} />)} />
                  <Param label="Oracle" value={market && (market.params.oracle === zeroAddress ? 'None' : <AddressLink chainId={chainId} address={market.params.oracle} />)} />
                  <Param label="Oracle price" value={price == null ? '—' : `${formatPrice(price)} ${loan?.symbol ?? ''} per ${collateral?.symbol ?? ''}`} />
                  <Param label="IRM" value={market && (market.params.irm === zeroAddress ? 'None' :
                    <span className="inline-flex items-center gap-1.5">
                      <AddressLink chainId={chainId} address={market.params.irm} />
                      {market.params.irm === adaptiveIrm && <Badge variant="outline" className="h-4 px-1 text-[10px]">AdaptiveCurve</Badge>}
                    </span>
                  )} />
                  <Param label="LLTV" value={market ? fmt.limit(market.params.lltv) : '—'} />
                  <Param label="Market fee" value={market ? fmt.wadPct(market.fee, 1) : '—'} />
                  <Param label="Market ID" value={<AddressLink chainId={chainId} address={marketId} className="[&_a]:hidden" />} />
                  <Param label="Last update" value={market ? new Date(Number(market.lastUpdate) * 1000).toLocaleString() : '—'} />
                </CardContent>
              </Card>
            </Section>
          </TabsContent>
          <TabsContent value="risk">{market ? <MarketRisk chainId={chainId} marketId={marketId} market={market} tokens={tokens} /> : <Skeleton className="h-64 w-full" />}</TabsContent>
          <TabsContent value="oracle">{market ? <MarketOracle chainId={chainId} market={market} tokens={tokens} /> : <Skeleton className="h-64 w-full" />}</TabsContent>
          <TabsContent value="irm">{market ? <MarketIrm chainId={chainId} market={market} /> : <Skeleton className="h-64 w-full" />}</TabsContent>
        </Tabs>

        <div className="lg:sticky lg:top-16">
          {market ? <MarketActionPanel detail={detail} chainId={chainId} /> : <Skeleton className="h-96 w-full" />}
        </div>
      </div>
    </div>
  )
}
