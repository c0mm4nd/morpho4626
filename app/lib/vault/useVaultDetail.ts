import { useQuery } from '@tanstack/react-query'
import { erc20Abi, erc4626Abi, type Address } from 'viem'
import { useAccount, useReadContracts } from 'wagmi'
import { lookup, useCurators, useListedVaults, useTokenPrices } from '@/lib/morpho-api/hooks'
import { useOnchainTokens } from '@/lib/morpho-api/onchain'
import { fetchVaultApy, fetchVaultState, type VaultVersion } from '@/lib/morpho-api/rest'

/** One vault (V1 MetaMorpho or V2): API metadata + live ERC-4626 reads for the connected account. */
export function useVaultDetail(chainId: number, vault: Address) {
  const { address: user } = useAccount()
  const listed = useListedVaults(chainId)
  const meta = listed.data?.find((v) => v.address.toLowerCase() === vault.toLowerCase())
  const curators = useCurators()

  const base = useReadContracts({
    contracts: [
      { chainId, address: vault, abi: erc4626Abi, functionName: 'asset' },
      { chainId, address: vault, abi: erc4626Abi, functionName: 'totalAssets' },
      { chainId, address: vault, abi: erc4626Abi, functionName: 'totalSupply' },
      { chainId, address: vault, abi: erc20Abi, functionName: 'name' },
      { chainId, address: vault, abi: erc20Abi, functionName: 'symbol' },
      { chainId, address: vault, abi: erc20Abi, functionName: 'decimals' },
    ],
    query: { refetchInterval: 30_000 },
  })
  const asset = (base.data?.[0]?.result as Address | undefined) ?? meta?.asset
  const shareDecimals = base.data?.[5]?.result as number | undefined
  const version: VaultVersion | undefined = meta?.version

  const userReads = useReadContracts({
    contracts: user && asset ? [
      { chainId, address: vault, abi: erc4626Abi, functionName: 'balanceOf', args: [user] },
      { chainId, address: vault, abi: erc4626Abi, functionName: 'maxWithdraw', args: [user] },
      { chainId, address: asset, abi: erc20Abi, functionName: 'balanceOf', args: [user] },
    ] : [],
    query: { enabled: !!user && !!asset },
  })
  const shares = userReads.data?.[0]?.result as bigint | undefined
  // ERC-4626 conversion of exactly one share: includes accrued-but-unminted fees, unlike totalAssets/totalSupply.
  const oneShare = useReadContracts({
    contracts: shareDecimals != null ? [{ chainId, address: vault, abi: erc4626Abi, functionName: 'convertToAssets', args: [10n ** BigInt(shareDecimals)] }] : [],
    query: { enabled: shareDecimals != null, refetchInterval: 60_000 },
  })
  const sharesToAssets = useReadContracts({
    contracts: shares != null ? [{ chainId, address: vault, abi: erc4626Abi, functionName: 'convertToAssets', args: [shares] }] : [],
    query: { enabled: shares != null },
  })

  const state = useQuery({
    queryKey: ['morpho-api', 'vault-state', chainId, vault],
    queryFn: ({ signal }) => fetchVaultState(version!, chainId, vault, signal),
    enabled: !!version,
    staleTime: 60_000,
  })
  const apy = useQuery({
    queryKey: ['morpho-api', 'vault-apy-windows', chainId, vault],
    queryFn: async ({ signal }) => {
      const windows = ['one_day', 'seven_days', 'thirty_days'] as const
      const values = await Promise.all(windows.map((w) => fetchVaultApy(version!, chainId, vault, w, signal).catch(() => null)))
      return Object.fromEntries(windows.map((w, i) => [w, values[i]])) as Record<(typeof windows)[number], number | null>
    },
    enabled: !!version,
    staleTime: 5 * 60_000,
  })

  const tokens = useOnchainTokens(chainId, [asset])
  const prices = useTokenPrices(chainId, [asset])
  const assetToken = lookup(tokens, asset)
  const userAssets = sharesToAssets.data?.[0]?.result as bigint | undefined
  const onchainMaxWithdraw = userReads.data?.[1]?.result as bigint | undefined
  const liquidity = state.data?.withdrawable_assets ?? undefined
  // Vault V2 reports maxWithdraw = 0 by design; bound by the indexed withdrawable liquidity instead.
  const maxWithdraw = version === 'v2'
    ? userAssets != null ? (liquidity != null && liquidity < userAssets ? liquidity : userAssets) : undefined
    : onchainMaxWithdraw

  return {
    user,
    vault,
    meta,
    version,
    curator: meta?.curator ? curators.get(`${chainId}:${meta.curator.toLowerCase()}`) : undefined,
    name: (base.data?.[3]?.result as string | undefined) ?? meta?.name,
    symbol: (base.data?.[4]?.result as string | undefined) ?? meta?.symbol,
    asset,
    assetToken,
    assetPrice: lookup(prices, asset),
    shareDecimals,
    sharePrice: oneShare.data?.[0]?.result as bigint | undefined,
    totalAssets: base.data?.[1]?.result as bigint | undefined,
    totalSupply: base.data?.[2]?.result as bigint | undefined,
    liquidity,
    apy: apy.data,
    shares,
    userAssets,
    maxWithdraw,
    assetBalance: userReads.data?.[2]?.result as bigint | undefined,
    isLoading: base.isLoading,
    error: base.data?.[0]?.status === 'failure' ? new Error('Not an ERC-4626 vault on this chain') : base.error,
  }
}
