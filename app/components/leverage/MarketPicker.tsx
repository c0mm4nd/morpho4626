import { useAccount } from 'wagmi'
import { useQuery } from '@tanstack/react-query'
import { markets } from '@/lib/leverage/pool/route'
import { atomicWallet } from '@/lib/leverage/capabilities'
import { Check, ChevronsUpDown } from 'lucide-react'
import { useMemo, useState } from 'react'
import { erc4626Abi, type Address } from 'viem'
import { TokenPair } from '@/components/data/display'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Command, CommandEmpty, CommandGroup, CommandInput, CommandItem, CommandList } from '@/components/ui/command'
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover'
import { Switch } from '@/components/ui/switch'
import { fmt } from '@/lib/format'
import { findSupportedLitePsmRouteConfig } from '@/lib/leverage/depositFunding'
import { loadCustomLitePsmRoutes } from '@/lib/leverage/customRoutes'
import { useChainReads } from '@/lib/morpho-api/onchain'
import { useMarketRows, type MarketRow } from '@/lib/morpho-api/rows'
import { cn } from '@/lib/utils'

export type RouteKind = 'erc4626' | 'psm' | 'none'

/** Classifies each market's collateral: ERC-4626 over the loan token, LitePSM-reachable, or unsupported. */
function useCollateralRoutes(chainId: number, rows: MarketRow[]) {
  const collaterals = useMemo(() => [...new Set(rows.map((r) => r.api.collateral_token))], [rows])
  // A revert means "not ERC-4626" (optional); a batch where every probe failed is an RPC failure, which
  // useChainReads turns into an error state with backoff retries instead of "no compatible markets".
  const calls = useMemo(() => collaterals.map((address) => ({ chainId, address, abi: erc4626Abi, functionName: 'asset', optional: true })), [collaterals, chainId])
  const reads = useChainReads('asset-probe', calls, Infinity)
  const assets = { data: reads.data }
  return useMemo(() => {
    const customRoutes = loadCustomLitePsmRoutes()
    const assetOf = new Map(collaterals.map((c, i) => [c.toLowerCase(), assets.data?.[i]?.status === 'success' ? (assets.data[i]!.result as Address) : null]))
    const kinds = new Map<string, RouteKind>()
    rows.forEach((row) => {
      const asset = assetOf.get(row.api.collateral_token.toLowerCase())
      if (!asset) return kinds.set(row.id, 'none')
      if (asset.toLowerCase() === row.api.loan_token.toLowerCase()) return kinds.set(row.id, 'erc4626')
      const psm = findSupportedLitePsmRouteConfig({ chainId, loanToken: row.api.loan_token, vaultAsset: asset, customRoutes })
      kinds.set(row.id, psm ? 'psm' : 'none')
    })
    return { kinds, isLoading: reads.isLoading, probeFailed: reads.failedChains.length > 0, retryProbe: () => reads.retry() }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [reads.data, reads.isLoading, reads.failedChains, rows, chainId])
}

export function MarketPicker({ chainId, value, onChange }: { chainId: number; value: string; onChange: (marketId: string) => void }) {
  const [open, setOpen] = useState(false)
  const { address, connector } = useAccount()
  const atomic = useQuery({
    queryKey: ['wallet_getCapabilities', address, connector?.uid, chainId],
    enabled: open && !!address && !!connector, retry: false,
    queryFn: async () => atomicWallet(await connector!.getProvider(), address!, chainId, connector!.id),
  })
  const pool = chainId === 1 && (value === 'aave' || value === 'spark') ? markets[value] : undefined
  const fluid = chainId === 1 && value === 'fluid'
  const euler = chainId === 1 && value === 'euler'
  const [compatibleOnly, setCompatibleOnly] = useState(true)
  const { rows, isLoading: listing, settling, error: listError, incomplete } = useMarketRows(chainId)
  const sized = useMemo(() => rows.filter((r) => (r.supplyUsd ?? 0) >= 10_000).sort((a, b) => (b.supplyUsd ?? 0) - (a.supplyUsd ?? 0)), [rows])
  const { kinds, isLoading, probeFailed } = useCollateralRoutes(chainId, sized)
  const visible = compatibleOnly ? sized.filter((r) => kinds.get(r.id) && kinds.get(r.id) !== 'none') : sized
  const selected = rows.find((r) => r.id.toLowerCase() === value.toLowerCase())

  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger asChild>
        <Button variant="outline" role="combobox" aria-expanded={open} className="h-10 w-full justify-between px-2.5">
          {fluid ? <span className="text-xs">Fluid T1 #14 · wstETH / USDC</span> : pool ? <span className="text-xs">{pool.label} · WETH / USDC</span> : euler ? <span className="text-xs">Euler v2 · eWETH-2 / eUSDC-2</span> : selected ? <TokenPair collateral={selected.collateral} loan={selected.loan} sub={`LLTV ${fmt.limit(selected.lltv)} · ${fmt.usd(selected.liquidityUsd)} liquidity`} /> : <span className="text-muted-foreground">{value ? <span className="font-mono text-xs">{value.slice(0, 10)}…{value.slice(-6)}</span> : 'Select a market…'}</span>}
          <ChevronsUpDown className="size-3.5 opacity-50" />
        </Button>
      </PopoverTrigger>
      <PopoverContent className="w-[min(420px,calc(100vw-2rem))] p-0" align="start">
        <Command>
          <CommandInput placeholder="Search collateral / loan…" className="h-9 text-xs" />
          <div className="flex items-center justify-between border-b px-3 py-1.5 text-[11px] text-muted-foreground">
            <span>{listError ? 'Could not load markets' : probeFailed ? 'Could not detect compatible markets (retrying)' : listing || settling ? 'Loading markets…' : incomplete.length ? `${visible.length} markets (some data missing)` : isLoading ? 'Detecting ERC-4626 collateral…' : `${visible.length} markets`}</span>
            <label className="flex items-center gap-1.5">Leverage-compatible only <Switch checked={compatibleOnly} onCheckedChange={setCompatibleOnly} className="scale-75" /></label>
          </div>
          <CommandList className="max-h-80">
            <CommandEmpty>{listError ? 'Could not load markets; retry later.' : probeFailed && compatibleOnly ? 'Could not check which markets are compatible; retrying. Turn off "compatible only" to see all.' : listing || settling || isLoading ? 'Loading markets…' : 'No market found.'}</CommandEmpty>
            {chainId === 1 && <CommandGroup heading="Euler v2 · Direct pair">
              <CommandItem value="Euler eWETH-2 eUSDC-2 WETH USDC" onSelect={() => { onChange('euler'); setOpen(false) }}>
                <Check className={cn('size-3.5', !euler && 'opacity-0')} /> eWETH-2 / eUSDC-2
              </CommandItem>
            </CommandGroup>}
            {chainId === 1 && <CommandGroup heading="Ethereum pools">
              {(['aave', 'spark'] as const).map(id => <CommandItem key={id}
                value={`${markets[id].label} WETH USDC`} disabled={id === 'spark' && !!address && !atomic.data}
                onSelect={() => { onChange(id); setOpen(false) }}>
                <Check className={cn('size-3.5', value !== id && 'opacity-0')} /> {markets[id].label} · WETH / USDC
                {address && !atomic.data && <Badge variant="outline" className="ml-auto text-[10px]">{id === 'aave' ? 'Partial only' : 'Atomic only'}</Badge>}
              </CommandItem>)}
            </CommandGroup>}
            {chainId === 1 && atomic.data && <CommandGroup heading="Fluid · Atomic wallet">
              <CommandItem value="Fluid T1 14 wstETH USDC" onSelect={() => { onChange('fluid'); setOpen(false) }}>
                <Check className={cn('size-3.5', !fluid && 'opacity-0')} /> T1 #14 · wstETH / USDC
              </CommandItem>
            </CommandGroup>}
            <CommandGroup heading="Morpho">
              {visible.map((row) => {
                const kind = kinds.get(row.id)
                return (
                  <CommandItem
                    key={row.id}
                    value={`${row.collateral?.symbol} ${row.loan?.symbol} ${row.id}`}
                    onSelect={() => {
                      onChange(row.id)
                      setOpen(false)
                    }}
                    className="gap-2"
                  >
                    <Check className={cn('size-3.5', row.id === selected?.id ? 'opacity-100' : 'opacity-0')} />
                    <TokenPair collateral={row.collateral} loan={row.loan} sub={`LLTV ${fmt.limit(row.lltv)} · ${fmt.usd(row.liquidityUsd)} liq · ${fmt.pct(row.borrowApy)} borrow`} />
                    {kind && kind !== 'none' && <Badge variant="outline" className="ml-auto h-4 px-1 text-[10px]">{kind === 'psm' ? 'PSM + 4626' : '4626'}</Badge>}
                  </CommandItem>
                )
              })}
            </CommandGroup>
          </CommandList>
          {chainId === 1 && !atomic.data && <p className="border-t p-2 text-[11px] text-muted-foreground">
            Fluid T1 #14 requires an atomic wallet. Pool opening and full exit require atomic batches. Standard wallets can partially deleverage on Aave Core. Its adapter cannot repay SparkLend.
          </p>}
        </Command>
      </PopoverContent>
    </Popover>
  )
}
