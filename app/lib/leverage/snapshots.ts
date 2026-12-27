import { requireMorpho } from '@/lib/chains'
import { type PublicClient, parseAbi, type Address, type Hex } from 'viem'
import { AccrualPosition } from '@morpho-org/blue-sdk'
import { fetchMarket, fetchPosition, fetchToken, fetchUser } from '@morpho-org/blue-sdk-viem'
import { buildMarketId, type MarketParams, type MorphoBundlerDepositAssetRoute } from '../../../sdk/morphoBundlerOfficial.js'
import {
  findSupportedLitePsmRouteConfig,
  litePsmWrapperViewAbi,
  resolveDepositAssetRoute,
  type SupportedLitePsmRouteConfig,
} from './depositFunding'
import { type BaseSnapshot, type VaultSnapshot, type ResolvedMarketConfig } from './types'
import { assertAddress } from './utils'
import { accrualTimestamp } from '@/lib/blue/accrual'

const erc4626InspectorAbi = parseAbi([
  'function previewDeposit(uint256 assets) view returns (uint256 shares)',
  'function previewMint(uint256 shares) view returns (uint256 assets)',
  'function previewRedeem(uint256 shares) view returns (uint256 assets)',
  'function previewWithdraw(uint256 assets) view returns (uint256 shares)',
  'function asset() view returns (address)',
])

const erc20BalanceOfAbi = parseAbi(['function balanceOf(address) view returns (uint256)'])
const erc20AllowanceAbi = parseAbi(['function allowance(address owner,address spender) view returns (uint256)'])
const erc20MetadataAbi = parseAbi(['function symbol() view returns (string)', 'function decimals() view returns (uint8)'])

export async function fetchBaseSnapshot(parameters: {
  client: PublicClient
  account: Address
  marketId?: Hex | null
  marketParams: MarketParams
  chainId: number
}): Promise<BaseSnapshot> {
  const { client } = parameters

  const marketId = (parameters.marketId ?? buildMarketId(parameters.marketParams)) as unknown as Parameters<
    typeof fetchMarket
  >[0]
  const [lastMarket, user, block] = await Promise.all([
    fetchMarket(marketId, client, { chainId: parameters.chainId }),
    fetchUser(parameters.account, client, { chainId: parameters.chainId }),
    client.getBlock({ blockTag: 'latest' }),
  ])
  // Accrue interest up to the latest block: the bundle's borrow settles it before anything else, so sizing
  // and the debt the user confirms must include it (the stored totals stop at the market's last update).
  const market = lastMarket.accrueInterest(accrualTimestamp(lastMarket.lastUpdate, block.timestamp))
  const [position, loanTokenInfo, collateralTokenInfo] = await Promise.all([
    fetchPosition(parameters.account, marketId, client, { chainId: parameters.chainId }),
    fetchToken(market.params.loanToken, client, { chainId: parameters.chainId }),
    fetchToken(market.params.collateralToken, client, { chainId: parameters.chainId }),
  ])
  const accrualPosition = new AccrualPosition(position, market)
  const { bundler3, morpho } = requireMorpho(parameters.chainId)
  const borrowAssets = market.toBorrowAssets(position.borrowShares)
  const [maxFlashLoanAssets, maxWrappedFlashLoanShares, walletLoanTokenBalance, walletLoanTokenAllowanceToAdapter] = await Promise.all([
    client.readContract({
      address: market.params.loanToken,
      abi: erc20BalanceOfAbi,
      functionName: 'balanceOf',
      args: [morpho],
    }),
    client.readContract({
      address: market.params.collateralToken,
      abi: erc20BalanceOfAbi,
      functionName: 'balanceOf',
      args: [morpho],
    }),
    client.readContract({
      address: market.params.loanToken,
      abi: erc20BalanceOfAbi,
      functionName: 'balanceOf',
      args: [parameters.account],
    }),
    client.readContract({
      address: market.params.loanToken,
      abi: erc20AllowanceAbi,
      functionName: 'allowance',
      args: [parameters.account, bundler3.generalAdapter1],
    }),
  ])

  return {
    marketId: market.id as Hex,
    market,
    accrualPosition,
    marketParams: {
      loanToken: market.params.loanToken,
      collateralToken: market.params.collateralToken,
      oracle: market.params.oracle,
      irm: market.params.irm,
      lltv: market.params.lltv,
    },
    borrowShares: position.borrowShares,
    borrowAssets,
    collateral: position.collateral,
    estimatedFullRepayAssets: borrowAssets,
    morphoNonce: user.morphoNonce,
    isBundlerAuthorized: user.isBundlerAuthorized,
    bundler3: bundler3.bundler3,
    generalAdapter1: bundler3.generalAdapter1,
    loanTokenSymbol: loanTokenInfo.symbol ?? 'Loan token',
    collateralTokenSymbol: collateralTokenInfo.symbol ?? 'Collateral token',
    loanTokenDecimals: loanTokenInfo.decimals ?? 18,
    collateralTokenDecimals: collateralTokenInfo.decimals ?? 18,
    maxFlashLoanAssets,
    maxWrappedFlashLoanShares,
    marketBorrowLiquidityAssets: market.liquidity,
    walletLoanTokenBalance,
    walletLoanTokenAllowanceToAdapter,
  }
}

export async function fetchMarketConfigById(parameters: {
  client: PublicClient
  marketId: Hex
  chainId: number
}): Promise<ResolvedMarketConfig> {
  const { client } = parameters

  const market = await fetchMarket(parameters.marketId as Parameters<typeof fetchMarket>[0], client, {
    chainId: parameters.chainId,
  })
  const [loanTokenInfo, collateralTokenInfo] = await Promise.all([
    fetchToken(market.params.loanToken, client, { chainId: parameters.chainId }),
    fetchToken(market.params.collateralToken, client, { chainId: parameters.chainId }),
  ])

  return {
    marketId: market.id as Hex,
    marketParams: {
      loanToken: market.params.loanToken,
      collateralToken: market.params.collateralToken,
      oracle: market.params.oracle,
      irm: market.params.irm,
      lltv: market.params.lltv,
    },
    loanTokenDecimals: loanTokenInfo.decimals ?? 18,
    collateralTokenDecimals: collateralTokenInfo.decimals ?? 18,
  }
}

export async function fetchVaultSnapshot(parameters: {
  client: PublicClient
  vault: Address
  shares: bigint
  assets: bigint
  wrappedFlashLoanTargetAssets?: bigint
  wrappedFlashLoanTargetShares?: bigint
  maxWrappedFlashLoanShares?: bigint
  chainId: number
  loanToken?: Address | null
  customLitePsmRoutes?: SupportedLitePsmRouteConfig[]
}): Promise<VaultSnapshot> {
  const { client } = parameters

  const [asset, previewRedeemAssets, previewDepositShares] = await Promise.all([
    client
      .readContract({
        address: parameters.vault,
        abi: erc4626InspectorAbi,
        functionName: 'asset',
      })
      .then((value) => assertAddress(value))
      .catch(() => null),
    parameters.shares > 0n
      ? client.readContract({
          address: parameters.vault,
          abi: erc4626InspectorAbi,
          functionName: 'previewRedeem',
          args: [parameters.shares],
        })
      : 0n,
    parameters.assets > 0n
      ? client.readContract({
          address: parameters.vault,
          abi: erc4626InspectorAbi,
          functionName: 'previewDeposit',
          args: [parameters.assets],
        })
      : 0n,
  ])

  const [depositValue, redeemCost] = await Promise.all([
    previewDepositShares ? client.readContract({ address: parameters.vault, abi: erc4626InspectorAbi,
      functionName: 'previewRedeem', args: [previewDepositShares] }) : 0n,
    parameters.shares && previewRedeemAssets ? client.readContract({ address: parameters.vault, abi: erc4626InspectorAbi,
      functionName: 'previewMint', args: [parameters.shares] }) : 0n,
  ])

  const wrappedFlashLoanTargetAssets = parameters.wrappedFlashLoanTargetAssets ?? 0n
  const wrappedFlashLoanTargetShares = parameters.wrappedFlashLoanTargetShares ?? 0n
  let wrappedFlashLoanRequestedShares = wrappedFlashLoanTargetShares
  let wrappedFlashLoanShares = 0n
  let wrappedFlashLoanRedeemAssets = 0n
  let wrappedFlashLoanRepaymentAssets = 0n

  if (wrappedFlashLoanTargetShares > 0n || wrappedFlashLoanTargetAssets > 0n) {
    if (wrappedFlashLoanRequestedShares === 0n) {
      wrappedFlashLoanRequestedShares = await client.readContract({
        address: parameters.vault,
        abi: erc4626InspectorAbi,
        functionName: 'previewWithdraw',
        args: [wrappedFlashLoanTargetAssets],
      })
    }

    const maxWrappedFlashLoanShares = parameters.maxWrappedFlashLoanShares ?? wrappedFlashLoanRequestedShares
    wrappedFlashLoanShares =
      wrappedFlashLoanRequestedShares < maxWrappedFlashLoanShares
        ? wrappedFlashLoanRequestedShares
        : maxWrappedFlashLoanShares

    if (wrappedFlashLoanShares > 0n) {
      ;[wrappedFlashLoanRedeemAssets, wrappedFlashLoanRepaymentAssets] = await Promise.all([
        client.readContract({
          address: parameters.vault,
          abi: erc4626InspectorAbi,
          functionName: 'previewRedeem',
          args: [wrappedFlashLoanShares],
        }),
        client.readContract({
          address: parameters.vault,
          abi: erc4626InspectorAbi,
          functionName: 'previewMint',
          args: [wrappedFlashLoanShares],
        }),
      ])
    }
  }

  let assetSymbol: string | null = null
  let assetDecimals: number | null = null
  let depositAssetRoute: MorphoBundlerDepositAssetRoute | null = null

  if (asset) {
    const [symbolResult, decimalsResult] = await Promise.all([
      client
        .readContract({
          address: asset,
          abi: erc20MetadataAbi,
          functionName: 'symbol',
        })
        .catch(() => null),
      client
        .readContract({
          address: asset,
          abi: erc20MetadataAbi,
          functionName: 'decimals',
        })
        .catch(() => null),
    ])

    assetSymbol = typeof symbolResult === 'string' && symbolResult.trim() ? symbolResult.trim() : null
    assetDecimals = decimalsResult == null ? null : Number(decimalsResult)

    if (parameters.loanToken) {
      const matchedLitePsmRoute = findSupportedLitePsmRouteConfig({
        chainId: parameters.chainId,
        loanToken: parameters.loanToken,
        vaultAsset: asset,
        customRoutes: parameters.customLitePsmRoutes,
      })

      if (matchedLitePsmRoute) {
        const [sellGemFeeWad, buyGemFeeWad, to18ConversionFactor] = await Promise.all([
          client.readContract({
            address: matchedLitePsmRoute.wrapper,
            abi: litePsmWrapperViewAbi,
            functionName: 'tin',
          }),
          client.readContract({
            address: matchedLitePsmRoute.wrapper,
            abi: litePsmWrapperViewAbi,
            functionName: 'tout',
          }),
          client.readContract({
            address: matchedLitePsmRoute.wrapper,
            abi: litePsmWrapperViewAbi,
            functionName: 'to18ConversionFactor',
          }),
        ])

        depositAssetRoute = resolveDepositAssetRoute({
          chainId: parameters.chainId,
          loanToken: parameters.loanToken,
          vaultAsset: asset,
          customRoutes: parameters.customLitePsmRoutes,
          sellGemFeeWad,
          buyGemFeeWad,
          to18ConversionFactor,
        })
      } else if (parameters.loanToken.toLowerCase() === asset.toLowerCase()) {
        depositAssetRoute = resolveDepositAssetRoute({
          chainId: parameters.chainId,
          loanToken: parameters.loanToken,
          vaultAsset: asset,
          customRoutes: parameters.customLitePsmRoutes,
        })
      }
    }
  }

  return {
    asset,
    assetSymbol,
    assetDecimals,
    depositAssetRoute,
    previewRedeemAssets,
    depositValue, redeemCost,
    redeemShares: parameters.shares,
    previewDepositShares,
    depositAssets: parameters.assets,
    wrappedFlashLoanTargetAssets,
    wrappedFlashLoanRequestedShares,
    wrappedFlashLoanShares,
    wrappedFlashLoanRedeemAssets,
    wrappedFlashLoanRepaymentAssets,
  }
}
