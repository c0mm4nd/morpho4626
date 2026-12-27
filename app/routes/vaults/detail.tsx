import { CuratorIcon } from '@/components/data/icons'
import { ProtocolBadge } from '@/components/protocols/ProtocolBadge'
import { ChainBadge } from '@/components/filters/NetworkSelect'
import { hasMorpho } from '@/lib/chains'
import { useRegistryCheck } from '@/components/tx/RevokeAllowance'
import { useParams } from 'react-router'
import { Card, CardContent } from '@/components/ui/card'
import { RewardBadge, RewardList } from '@/components/rewards/RewardBadge'
import { useMerklRewards } from '@/lib/merkl/hooks'
import { MorphoUnavailable, UnsupportedChain } from '@/components/layout/UnsupportedChain'
import { isSupportedChain } from '@/lib/wagmi'
import { isAddress, type Address } from 'viem'
import {
  AddressLink, Apy, PageHeader, Section, Stat, StatGrid, TokenIcon, VersionBadge,
} from '@/components/data/display'
import { VaultActionPanel } from '@/components/vault/VaultActionPanel'
import { VaultAllocations } from '@/components/vault/VaultAllocations'
import { useVaultFees, VaultGovernance, VaultHistory, VaultWithdrawals } from '@/components/vault/VaultInsights'
import { Param } from '@/components/blue/MarketInsights'
import { formatPrice } from '@/components/blue/MarketActionPanel'
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs'
import { formatUnits } from 'viem'
import { Alert, AlertDescription } from '@/components/ui/alert'
import { Badge } from '@/components/ui/badge'
import { Skeleton } from '@/components/ui/skeleton'
import { fmt, toUsd } from '@/lib/format'
import { useVaultDetail } from '@/lib/vault/useVaultDetail'

export function VaultDetail() {
  const chainId = Number(useParams().chainId)
  if (!isSupportedChain(chainId)) return <UnsupportedChain chainId={chainId} />
  return hasMorpho(chainId) ? <VaultDetailView chainId={chainId} /> : <MorphoUnavailable chainId={chainId} />
}

function VaultDetailView({ chainId }: { chainId: number }) {
  const params = useParams()
  const vault = (isAddress(params.address ?? '') ? params.address : '0x0000000000000000000000000000000000000000') as Address
  const detail = useVaultDetail(chainId, vault)
  const { assetToken, assetPrice, meta } = detail
  const factory = useRegistryCheck(chainId, detail.asset, vault, detail.listed ? undefined : 'morpho')
  const verified = detail.listed || (factory.isSuccess && factory.data)
  const merkl = useMerklRewards()
  const rewards = merkl.vault(chainId, vault)
  const fees = useVaultFees(chainId, vault, detail.version, meta)

  if (detail.error) return <>
    <Alert variant="destructive"><AlertDescription>{detail.error.message}</AlertDescription></Alert>
    {detail.asset ? <VaultActionPanel detail={detail} chainId={chainId} verified={verified} />
      : <p>Cannot verify the vault asset. Allowance recovery is unavailable.</p>}
  </>

  const usd = (v: bigint | undefined) => fmt.usd(toUsd(v, assetToken?.decimals, assetPrice))
  const amount = (v: bigint | undefined) => `${fmt.amount(v, assetToken?.decimals)} ${assetToken?.symbol ?? ''}`

  return (
    <div className="space-y-4">
      <PageHeader
        title={
          <span className="flex items-center gap-2">
            <TokenIcon token={assetToken} className="size-7" />
            {detail.name ?? <Skeleton className="h-5 w-48" />}
            {verified && detail.version && <VersionBadge version={detail.version} />}
          </span>
        }
        meta={
          <>
            {verified ? <ProtocolBadge protocol="morpho" /> : <Badge variant="outline">Custom ERC-4626</Badge>}<ChainBadge chainId={chainId} />
            {detail.curator && (
              <span className="inline-flex items-center gap-1.5 text-muted-foreground">
                {detail.curator.image_url && <CuratorIcon src={detail.curator.image_url} name={detail.curator.name} />}
                Curated by <span className="text-foreground">{detail.curator.name}</span>
              </span>
            )}
            <AddressLink chainId={chainId} address={vault} />
          </>
        }
      />

      <StatGrid>
        <Stat label="Total deposits" value={usd(detail.totalAssets)} sub={amount(detail.totalAssets)} />
        <Stat label="Liquidity" value={usd(detail.liquidity)} sub={amount(detail.liquidity)} hint="Assets withdrawable right now across allocated markets" />
        <Stat label="APY 24h" value={<Apy value={detail.apy?.one_day} className="text-success" />} sub={<RewardBadge rewards={rewards} className="-ml-1" />} hint="Realized, net of fees; Merkl rewards are extra" />
        <Stat label="APY 7d" value={<Apy value={detail.apy?.seven_days} />} />
        <Stat label="APY 30d" value={<Apy value={detail.apy?.thirty_days} />} />
        <Stat
          label="Fees"
          value={fees.performanceFee == null ? '—' : fmt.limit(fees.performanceFee)}
          sub={fees.managementFeeAnnual ? `+ ${fmt.wadPct(fees.managementFeeAnnual, 2)}/yr mgmt` : 'performance'}
        />
      </StatGrid>

      <div className="grid items-start gap-4 [&>*]:min-w-0 lg:grid-cols-[minmax(0,1fr)_360px]">
        <Tabs defaultValue="overview" className="gap-4">
          <TabsList className="h-8">
            <TabsTrigger value="overview" className="px-3 text-xs">Overview</TabsTrigger>
            <TabsTrigger value="allocation" className="px-3 text-xs">Allocation</TabsTrigger>
            <TabsTrigger value="governance" className="px-3 text-xs">Governance</TabsTrigger>
          </TabsList>
          <TabsContent value="overview" className="space-y-4">
            {merkl.partial && !merkl.error && <p className="text-xs text-warning">Merkl campaign data is incomplete.</p>}
            {merkl.error && <p className="text-[11px] text-muted-foreground">Merkl rewards are unavailable right now; this vault may have incentives.</p>}
            {rewards.campaigns.length > 0 && (
              <Section title="Rewards (Merkl)">
                <Card className="py-0"><CardContent className="p-3 text-xs"><RewardList campaigns={rewards.campaigns} /></CardContent></Card>
              </Section>
            )}
            <VaultHistory chainId={chainId} vault={vault} version={detail.version} asset={assetToken} assetFailed={detail.assetTokenFailed} onRetryAsset={detail.retryTokens} />
            <VaultWithdrawals chainId={chainId} vault={vault} version={detail.version} asset={assetToken} />
            <Section title="Vault">
              <div className="grid gap-x-6 rounded-md border bg-card px-3 py-1 sm:grid-cols-2">
                <Param label="Asset" value={detail.asset && <AddressLink chainId={chainId} address={detail.asset} label={assetToken?.symbol ?? undefined} />} />
                <Param label="Share token" value={detail.symbol} />
                <Param label="Share price" hint="convertToAssets(1 share)" value={detail.sharePrice != null && assetToken
                  ? `${formatPrice(Number(formatUnits(detail.sharePrice, assetToken.decimals)))} ${assetToken.symbol ?? ''}`
                  : '—'} />
                <Param label="Total shares" value={detail.totalSupply != null ? fmt.amount(detail.totalSupply, detail.shareDecimals) : '—'} />
                <Param label="Version" value={!verified ? 'Unverified ERC-4626' : `${detail.version === 'v2' ? 'Vault V2' : detail.version === 'v1' ? 'MetaMorpho V1' : '—'}${{ listed: '', checking: ' · checking listing…', unavailable: ' · listing unavailable', unlisted: ' · unlisted' }[detail.listing]}`} />
                <Param label="Created" value={meta?.createdAt ? new Date(meta.createdAt * 1000).toLocaleDateString() : '—'} />
              </div>
            </Section>
          </TabsContent>
          <TabsContent value="allocation">
            <VaultAllocations
              chainId={chainId}
              vault={vault}
              version={detail.version}
              total={detail.totalAssets}
              decimals={assetToken?.decimals}
              price={assetPrice}
            />
          </TabsContent>
          <TabsContent value="governance">
            <VaultGovernance chainId={chainId} vault={vault} meta={meta} asset={assetToken} />
          </TabsContent>
        </Tabs>
        <div className="lg:sticky lg:top-16">
          <VaultActionPanel key={`${chainId}-${vault}-${detail.user}`} detail={detail} chainId={chainId} verified={verified} />
        </div>
      </div>
    </div>
  )
}
