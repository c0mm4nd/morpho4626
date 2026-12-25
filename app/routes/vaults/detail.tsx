import { useParams } from 'react-router'
import { UnsupportedChain } from '@/components/layout/UnsupportedChain'
import { isSupportedChain } from '@/lib/wagmi'
import { isAddress, type Address } from 'viem'
import {
  AddressLink, Apy, chainName, PageHeader, Section, Stat, StatGrid, TokenIcon, VersionBadge,
} from '@/components/data/display'
import { VaultActionPanel } from '@/components/vault/VaultActionPanel'
import { VaultAllocations } from '@/components/vault/VaultAllocations'
import { Alert, AlertDescription } from '@/components/ui/alert'
import { Badge } from '@/components/ui/badge'
import { Skeleton } from '@/components/ui/skeleton'
import { fmt, toUsd } from '@/lib/format'
import { useVaultDetail } from '@/lib/vault/useVaultDetail'

export function VaultDetail() {
  const chainId = Number(useParams().chainId)
  return isSupportedChain(chainId) ? <VaultDetailView chainId={chainId} /> : <UnsupportedChain chainId={chainId} />
}

function VaultDetailView({ chainId }: { chainId: number }) {
  const params = useParams()
  const vault = (isAddress(params.address ?? '') ? params.address : '0x0000000000000000000000000000000000000000') as Address
  const detail = useVaultDetail(chainId, vault)
  const { assetToken, assetPrice, meta } = detail

  if (detail.error) return <Alert variant="destructive"><AlertDescription>{detail.error.message}</AlertDescription></Alert>

  const usd = (v: bigint | undefined) => fmt.usd(toUsd(v, assetToken?.decimals, assetPrice))
  const amount = (v: bigint | undefined) => `${fmt.amount(v, assetToken?.decimals)} ${assetToken?.symbol ?? ''}`

  return (
    <div className="space-y-4">
      <PageHeader
        title={
          <span className="flex items-center gap-2">
            <TokenIcon token={assetToken} className="size-7" />
            {detail.name ?? <Skeleton className="h-5 w-48" />}
            {detail.version && <VersionBadge version={detail.version} />}
          </span>
        }
        meta={
          <>
            <Badge variant="secondary" className="h-5 text-[11px]">{chainName(chainId)}</Badge>
            {detail.curator && (
              <span className="inline-flex items-center gap-1.5 text-muted-foreground">
                {detail.curator.image_url && <img src={detail.curator.image_url} alt="" className="size-4 rounded-full" />}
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
        <Stat label="APY 24h" value={<Apy value={detail.apy?.one_day} className="text-success" />} hint="Realized, net of fees" />
        <Stat label="APY 7d" value={<Apy value={detail.apy?.seven_days} />} />
        <Stat label="APY 30d" value={<Apy value={detail.apy?.thirty_days} />} />
        <Stat
          label="Fees"
          value={fmt.wadPct(meta?.performanceFee ?? 0n, 0)}
          sub={meta?.managementFee ? `+ ${fmt.wadPct(meta.managementFee, 2)} mgmt` : 'performance'}
        />
      </StatGrid>

      <div className="grid items-start gap-4 [&>*]:min-w-0 lg:grid-cols-[minmax(0,1fr)_360px]">
        <div className="space-y-4">
          <Section title="Market allocation">
            <VaultAllocations
              chainId={chainId}
              vault={vault}
              version={detail.version}
              total={detail.totalAssets}
              decimals={assetToken?.decimals}
              price={assetPrice}
            />
          </Section>
          <Section title="Vault">
            <div className="grid gap-x-6 gap-y-1 rounded-md border bg-card p-3 text-xs sm:grid-cols-2">
              {[
                ['Asset', detail.asset && <AddressLink chainId={chainId} address={detail.asset} label={assetToken?.symbol ?? undefined} />],
                ['Share token', detail.symbol],
                ['Owner', meta?.owner && <AddressLink chainId={chainId} address={meta.owner} />],
                ['Curator', meta?.curator && <AddressLink chainId={chainId} address={meta.curator} />],
                ['Version', detail.version === 'v2' ? 'Vault V2' : detail.version === 'v1' ? 'MetaMorpho V1' : 'Unlisted'],
                ['Created', meta ? new Date(meta.createdAt * 1000).toLocaleDateString() : '—'],
              ].map(([label, value]) => (
                <div key={String(label)} className="flex items-center justify-between gap-3 border-b border-dashed py-1">
                  <span className="text-muted-foreground">{label}</span>
                  <span className="num truncate">{value ?? '—'}</span>
                </div>
              ))}
            </div>
          </Section>
        </div>
        <div className="lg:sticky lg:top-16">
          {detail.assetToken ? <VaultActionPanel detail={detail} chainId={chainId} /> : <Skeleton className="h-80 w-full" />}
        </div>
      </div>
    </div>
  )
}
