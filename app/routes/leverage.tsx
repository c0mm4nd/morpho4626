import { type AccrualPosition } from '@morpho-org/blue-sdk'
import { borrowApyOf, supplyApyOf } from '@/lib/blue/accrual'
import { AlertTriangle, ArrowRightLeft, ChevronDown, Info, Loader2, Repeat } from 'lucide-react'
import { useEffect, useMemo, useRef } from 'react'
import { useForm, useWatch } from 'react-hook-form'
import { Link, useSearchParams } from 'react-router'
import { formatUnits, parseUnits } from 'viem'
import { useChainId } from 'wagmi'
import { formatPrice, hfText, ltvText, revealDifference } from '@/components/blue/MarketActionPanel'
import { chainName, HealthFactor, healthTone, PageHeader, Section, toneClass } from '@/components/data/display'
import { WalletButton } from '@/components/layout/WalletButton'
import { ChoiceField, SwitchField, TextField } from '@/components/leverage/fields'
import { parseRiskLimits } from '@/lib/leverage/risk'
import { useLeverageWallet } from '@/lib/leverage/useLeverageWallet'
import { useFluidEngine } from '@/lib/leverage/fluid/useFluidEngine'
import { vault as fluidVault, wsteth } from '@/lib/leverage/fluid/route'
import { poolPreview } from '@/components/leverage/poolPreview'
import { usePoolEngine } from '@/lib/leverage/pool/usePoolEngine'
import { markets, ga, router, usdc } from '@/lib/leverage/pool/route'
import { eulerPreview } from '@/components/leverage/eulerPreview'
import { cv, dv, minimumDebt, smallExit, weth } from '@/lib/leverage/euler/route'
import { useEulerEngine } from '@/lib/leverage/euler/useEulerEngine'
import { MarketPicker } from '@/components/leverage/MarketPicker'
import { HealthConfirmation, useHealthConfirmation } from '@/components/tx/HealthConfirmation'
import { Preview, type PreviewRow } from '@/components/tx/Preview'
import { RevokeAllowance } from '@/components/tx/RevokeAllowance'
import { TxSteps } from '@/components/tx/TxSteps'
import { Alert, AlertDescription } from '@/components/ui/alert'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card'
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from '@/components/ui/collapsible'
import { Separator } from '@/components/ui/separator'
import { Slider } from '@/components/ui/slider'
import { Tabs, TabsList, TabsTrigger } from '@/components/ui/tabs'
import { fmt, oraclePrice } from '@/lib/format'
import { isRawBundlerAction, type BundlerExecutionAction } from '@/lib/leverage/depositFunding'
import { defaultLeverageForm, useLeverageEngine, type LeverageForm } from '@/lib/leverage/useLeverageEngine'
import { describeDepositAssetRoute, stringifyForDisplay } from '@/lib/leverage/utils'
import { useSwapEngine } from '@/lib/swap/useSwapEngine'
import type { TxStep } from '@/lib/tx/useTxFlow'
import { useTxFlow } from '@/lib/tx/useTxFlow'
import { MorphoUnavailable, UnsupportedChain } from '@/components/layout/UnsupportedChain'
import { isSupportedChain } from '@/lib/wagmi'
import { chainCapabilities, hasMorpho, requireMorpho } from '@/lib/chains'

type Token = { symbol: string; decimals: number }

function leverageOf(position: AccrualPosition | undefined) {
  const value = position?.collateralValue
  if (!position || value == null || value === 0n) return null
  const equity = value - position.borrowAssets
  return equity > 0n ? Number(value) / Number(equity) : null
}

function positionCompare(before: AccrualPosition | undefined, after: AccrualPosition | undefined, loan: Token, collateral: Token, limits: ReturnType<typeof parseRiskLimits>): PreviewRow[] {
  const ltv = (p: AccrualPosition, d?: number) => ltvText(p, d, limits.maxLtvAfter)
  const hf = (p: AccrualPosition, d?: number) => hfText(p, d, limits.minHealthAfter)
  // `raw` detects changes that display rounding would hide.
  const row = (label: string, read: (p: AccrualPosition) => string, raw: (p: AccrualPosition) => bigint | number | null | undefined, tone?: (p: AccrualPosition) => string | undefined, precise?: (p: AccrualPosition, digits: number) => string): PreviewRow => {
    const b = before ? read(before) : '—'
    const a = after ? read(after) : undefined
    const changed = a != null && (a !== b || (!!before && raw(before) !== raw(after!)))
    // A real change hidden by rounding gets more decimals so before/after actually differ on screen.
    if (changed && a === b && precise && before && after) {
      const [pb, pa] = revealDifference(before, after, precise)
      return { label, before: pb, after: pa, changed, tone: tone ? tone(after) : undefined }
    }
    return { label, before: b, after: a, changed, tone: after && tone ? tone(after) : undefined }
  }
  return [
    row('Collateral', (p) => `${fmt.exact(p.collateral, collateral.decimals, 4)} ${collateral.symbol}`, (p) => p.collateral),
    row('Debt', (p) => `${fmt.exact(p.borrowAssets, loan.decimals, 4)} ${loan.symbol}`, (p) => p.borrowAssets),
    row('Leverage', (p) => {
      const l = leverageOf(p)
      return l == null ? '—' : `${l.toFixed(2)}×`
    }, (p) => leverageOf(p)),
    row('LTV / LLTV', ltv, (p) => p.ltv, undefined, ltv),
    row('Health factor', hf, (p) => (p.borrowShares === 0n ? undefined : p.healthFactor), (p) => (p.borrowShares === 0n ? undefined : toneClass[healthTone(p.healthFactor)]), hf),
    row('Liquidation price', (p) => (p.borrowShares === 0n ? '—' : formatPrice(oraclePrice(p.liquidationPrice, loan.decimals, collateral.decimals))), (p) => p.liquidationPrice),
    row('Borrow APY', (p) => fmt.pct(borrowApyOf(p.market)), (p) => borrowApyOf(p.market)),
  ]
}

function actionLabel(action: BundlerExecutionAction) {
  if (isRawBundlerAction(action)) return { type: action.args[4] ?? 'rawCall', children: [] as BundlerExecutionAction[] }
  const children = action.type === 'morphoFlashLoan' ? (action.args[2] as BundlerExecutionAction[]) : []
  return { type: action.type, children }
}

/** Route-agnostic view model consumed by the preview and execution panels. */
type View = {
  loan: Token
  collateral: Token
  before?: AccrualPosition
  after?: AccrualPosition
  actions?: BundlerExecutionAction[]
  rawDetails?: unknown
  rows: PreviewRow[]
  notes: string[]
  warnings: string[]
  error: string
  pending: boolean
  /** Built from data that cannot be refreshed right now (offline / paused / placeholder): hide its numbers. */
  stale: boolean
  ready: boolean
  routeLabel: string | null
  walletBalance?: bigint
  flashLiquidity?: bigint
  buildSteps: (accepted?: bigint) => TxStep[]
  account?: string
}

export function Leverage() {
  const [params, setParams] = useSearchParams()
  const walletChain = useChainId()
  const chainId = params.has('chain') ? Number(params.get('chain')) : walletChain
  // A deep link pins the workbench to its chain until the user switches network in the top bar;
  // then the URL follows the new chain and the old chain's market is dropped.
  const previousWalletChain = useRef(walletChain)
  useEffect(() => {
    if (previousWalletChain.current === walletChain) return
    previousWalletChain.current = walletChain
    if (params.has('chain') && Number(params.get('chain')) !== walletChain) setParams({ chain: String(walletChain) }, { replace: true })
  }, [walletChain, params, setParams])
  if (!isSupportedChain(chainId)) return <UnsupportedChain chainId={chainId} />
  if (!hasMorpho(chainId)) return <MorphoUnavailable chainId={chainId} />
  if (!chainCapabilities(chainId).leverage) return <NoLeverage chainId={chainId} />
  // Remount per chain so the form, market and engines never mix state across networks.
  return <Workbench key={chainId} chainId={chainId} />
}

function NoLeverage({ chainId }: { chainId: number }) {
  return (
    <div className="space-y-4">
      <PageHeader title="Leverage workbench" />
      <Card className="items-center gap-2 border-dashed py-16 text-center shadow-none">
        <Info className="size-5 text-muted-foreground" />
        <p className="text-sm font-medium">Leverage is not available on {chainName(chainId)}</p>
        <p className="max-w-md text-xs text-muted-foreground">
          Single-transaction leverage runs through Morpho Bundler3 and GeneralAdapter1, which are not deployed on this chain.
          Markets and vaults still support direct supply, borrow, collateral and repay from their detail pages.
        </p>
      </Card>
    </div>
  )
}

function Workbench({ chainId }: { chainId: number }) {
  const [params, setParams] = useSearchParams()
  const form = useForm<LeverageForm>({ defaultValues: { ...defaultLeverageForm, marketId: params.get('market') ?? '' } })
  const fields = useWatch({ control: form.control }) as LeverageForm
  const wallet = useLeverageWallet(chainId === 1)
  const protocol = chainId === 1 && (fields.marketId === 'aave' || fields.marketId === 'spark') ? fields.marketId : undefined
  const isFluid = chainId === 1 && fields.marketId === 'fluid'
  const market = isFluid ? 'fluid' : protocol
  const blocked = market && !wallet.routes[market]
  const eoaPartial = protocol === 'aave' && wallet.routes.partialOnly
  // Apply the wallet restriction on the first render, including when accounts change.
  const values = useMemo<LeverageForm>(() => eoaPartial ? { ...fields, mode: 'redeem', withdrawAll: false } : fields, [fields, eoaPartial])
  const swapAvailable = chainCapabilities(chainId).swap
  const isEuler = chainId === 1 && values.marketId === 'euler'
  const euler = useEulerEngine(isEuler, values)
  const pool = usePoolEngine(protocol, values, wallet)
  const fluid = useFluidEngine(isFluid, values, wallet)
  const poolRows = poolPreview(isFluid ? fluid.plan : pool.plan)
  const direct = isFluid || isEuler || !!protocol
  const isSwap = !direct && values.route === 'swap' && swapAvailable
  const engine = useLeverageEngine(chainId, values)
  const swap = useSwapEngine(chainId, values, isSwap)
  const flow = useTxFlow(chainId)

  useEffect(() => {
    if (values.marketId && values.marketId !== params.get('market')) setParams({ chain: String(chainId), market: values.marketId }, { replace: true })
  }, [values.marketId, chainId, params, setParams])

  // The vault route needs an ERC-4626 path: none for plain collateral, and exits from PSM-routed vaults
  // (redeem → buyGem) are not built, so both fall back to the Velora swap route.
  // Vaults with request-based (async) redemption quote previewRedeem = 0 and cannot be exited in one bundle.
  const asyncRedeem = values.mode === 'redeem' && (engine.syncRedeemBlocked
    || (!!engine.vaultSnapshot && engine.vaultSnapshot.redeemShares > 0n && engine.vaultSnapshot.previewRedeemAssets === 0n))
  const psmExit = values.mode === 'redeem' && engine.route?.depositAssetRoute?.kind === 'psm'
  const vaultRouteAvailable = !!engine.route?.depositAssetRoute && !psmExit && !asyncRedeem
  useEffect(() => {
    if (engine.route && !vaultRouteAvailable && values.route === 'vault' && swapAvailable) form.setValue('route', 'swap')
  }, [engine.route, vaultRouteAvailable, values.route, form, swapAvailable])

  let limits: ReturnType<typeof parseRiskLimits> = {}
  try { limits = parseRiskLimits(values) } catch { /* Invalid fields are reported by the engine. */ }
  const eulerRows = eulerPreview(euler.plan)
  const view = useMemo<View>(() => {
    if (isFluid) {
      const { plan } = fluid
      return {
        loan: { symbol: 'USDC', decimals: 6 }, collateral: { symbol: 'wstETH', decimals: 18 },
        rawDetails: plan && { vault: plan.market, nft: plan.nft, rawPosition: plan.rawPosition, inputs: plan.inputs,
          receiver: plan.receiver, quote: plan.quote, fees: plan.fees, permissions: plan.permissions,
          calls: plan.calls.map(c => [c.address, c.functionName, c.args]) },
        rows: poolRows.rows, notes: [
          'Your wallet operates its own NFT. The initial borrow or withdrawal must pass Fluid checks before the swap.',
          'We check the borrow fee, rate, HF and LTV before signing. Fluid cannot cap fees or enforce your custom limits on chain. They can change before execution.',
          ...(values.mode === 'redeem' && values.withdrawAll ? [
            'The sale is fixed. Full exit repays all debt at execution, including later borrowing within the cap, and returns all remaining collateral. If the cap is insufficient, the entire batch reverts. The empty NFT stays in your wallet.',
          ] : []),
        ],
        warnings: plan?.warnings ?? [], error: fluid.error, pending: fluid.pending, stale: fluid.pending, ready: !!plan,
        routeLabel: 'Fluid T1 #14 · Uniswap V3 via WETH', account: fluid.account, buildSteps: fluid.buildSteps,
      }
    }
    if (protocol) {
      const { plan, flash } = pool
      return {
        loan: { symbol: 'USDC', decimals: 6 }, collateral: { symbol: 'WETH', decimals: 18 },
        rawDetails: plan && { pool: plan.market, inputs: plan.inputs, receiver: plan.receiver, fees: plan.fees,
          permissions: plan.permissions, calls: plan.calls.map(c => [c.address, c.functionName, c.args]) },
        rows: poolRows.rows, notes: [
          'Only WETH collateral and variable USDC debt are supported. Other debt or collateral changes the borrowing and withdrawal limits.',
          'Custom HF, LTV, rates and share prices are checked before signing. They can change before execution.',
          ...(flash && protocol === 'aave' ? [
            'Morpho funds repayment first. The swap minimum is enforced on chain. The deadline applies to signing only. Revoke any unused aWETH approval after cancellation.',
          ] : values.mode === 'redeem' && values.withdrawAll ? [
            'The wallet repays all variable USDC debt within the cap or the batch reverts. All remaining WETH at execution, including later deposits, returns to you. The sale amount stays fixed.',
          ] : []),
        ],
        warnings: plan?.warnings ?? [], error: pool.error, pending: pool.pending, stale: pool.pending, ready: !!plan,
        routeLabel: markets[protocol].label + (flash && protocol === 'aave' ? ' · Morpho flash loan' : ' · Uniswap V3'),
        account: pool.account, buildSteps: pool.buildSteps,
      }
    }
    if (isEuler) {
      const { plan } = euler
      return {
        loan: { symbol: 'USDC', decimals: 6 }, collateral: { symbol: 'WETH', decimals: 18 },
        rawDetails: plan && { account: plan.account, inputs: plan.inputs, permissions: plan.permissions, items: plan.calls[0].args },
        rows: eulerRows.rows, notes: plan && !plan.inputs.sell ? [
          'Debt is zero. Full exit verifies zero debt, disables the controller and returns all WETH without a swap.',
        ] : [
          'EVC checks solvency at the end of the batch. SwapVerifier enforces the deadline and debt cap. A worse direct price reverts.',
          'Custom HF, LTV and share prices are checked before signing only. They can change before execution.',
          ...(plan && !plan.simulated ? ['Your RPC cannot simulate the approval and batch together. The funded batch must pass simulation after approval.'] : []),
          ...(values.mode === 'redeem' ? [values.withdrawAll
            ? 'Exit clears all debt or reverts. Remaining collateral includes any deposits made before execution.'
            : 'Repayment is capped at the live debt. Unused USDC returns to your wallet.'] : []),
        ],
        warnings: plan?.warnings ?? [], error: euler.error, pending: euler.pending, stale: euler.pending, ready: !!plan,
        routeLabel: plan && !plan.inputs.sell ? 'Euler v2 · Release collateral' : 'Euler v2 · Uniswap V2', account: euler.account, buildSteps: euler.buildSteps,
      }
    }
    if (isSwap) {
      const { detail, plan, quote } = swap
      const loan = { symbol: detail.loan?.symbol ?? '', decimals: detail.loan?.decimals ?? 18 }
      const collateral = { symbol: detail.collateral?.symbol ?? '', decimals: detail.collateral?.decimals ?? 18 }
      const src = values.mode === 'deposit' ? loan : collateral
      const dst = values.mode === 'deposit' ? collateral : loan
      const amount = (v: bigint | undefined, t: Token) => (v == null ? '—' : `${fmt.exact(v, t.decimals, 4)} ${t.symbol}`)
      const rows: PreviewRow[] = quote ? [
        { label: 'Sell', before: amount(quote.srcAmount, src) },
        { label: 'Quoted out', before: amount(quote.quotedDstAmount, dst) },
        { label: 'Minimum out', before: amount(quote.minDstAmount, dst) },
        { label: 'Execution rate', before: `${formatPrice(Number(formatUnits(quote.quotedDstAmount, dst.decimals)) / Number(formatUnits(quote.srcAmount, src.decimals)))} ${dst.symbol}/${src.symbol}` },
        { label: 'Flash loan', before: amount(plan.result?.flashAssets, loan) },
      ] : []
      if (plan.cost) rows.push({ label: 'Net cost vs oracle at minimum', before: `${plan.cost.bps} bps` })
      if (detail.market) rows.push({ label: 'Market liquidity', before: amount(detail.market.liquidity, loan) })
      return {
        loan, collateral,
        before: detail.position,
        after: plan.result?.finalPosition,
        actions: plan.result?.actions as BundlerExecutionAction[] | undefined,
        rawDetails: plan.result && { actions: plan.result.actions, authorization: plan.result.authorization, quote },
        rows,
        notes: [
          'Velora (ParaSwap) Augustus v6.2 route executed by Bundler3 ParaswapAdapter; leftover tokens are swept back to you.',
          ...(psmExit ? ['PSM-routed vaults exit through a swap: the collateral is sold for the loan token directly instead of redeem + LitePSM buyGem.'] : []),
          ...(asyncRedeem ? ['This vault does not redeem synchronously (maxRedeem = 0, request-based redemption), so the exit sells the vault shares through Velora instead. If no swap route exists, use the vault\'s own redemption request flow.'] : []),
        ],
        warnings: plan.cost?.warnings ?? [],
        error: swap.quoteError || plan.error || swap.riskError,
        pending: swap.quoting,
        stale: swap.quoting && !swap.quoteFetching,
        // (a failed requote with an older quote cached also counts as stale via `quoting`)
        ready: !!plan.result && !swap.riskError,
        routeLabel: detail.loan && detail.collateral ? `${src.symbol} → Velora → ${dst.symbol}` : null,
        walletBalance: detail.loanBalance,
        flashLiquidity: detail.market?.liquidity,
        buildSteps: swap.buildSteps,
        account: detail.user,
      }
    }
    const { snapshot, draft, route } = engine
    const loan = { symbol: snapshot?.loanTokenSymbol ?? '', decimals: snapshot?.loanTokenDecimals ?? 18 }
    const collateral = { symbol: snapshot?.collateralTokenSymbol ?? '', decimals: snapshot?.collateralTokenDecimals ?? 18 }
    const preview = draft.executionPreview
    const amount = (v: bigint | undefined, t: Token = loan) => (v == null ? '—' : `${fmt.exact(v, t.decimals, 4)} ${t.symbol}`)
    // Vault deposits are denominated in the vault asset, which differs from the loan token on PSM routes.
    const depositToken = { symbol: route?.assetSymbol ?? loan.symbol, decimals: route?.assetDecimals ?? loan.decimals }
    const rows: PreviewRow[] = []
    if (preview?.kind === 'deposit') {
      rows.push(
        { label: 'Wallet in', before: amount(preview.walletAssetsIn) },
        { label: 'Flash loan', before: amount(preview.flashAssets, preview.flashAssetKind === 'vault-shares' ? collateral : loan) },
        { label: 'Deposited into vault', before: amount(preview.totalDepositAssets, depositToken) },
        { label: 'Additional borrow', before: amount(preview.additionalBorrowAssets) },
        { label: 'Net loan token out', before: amount(preview.netLoanTokenOut) },
        { label: 'Loop iterations', before: preview.loopEnabled ? `${preview.iterationCount}${preview.completed ? '' : ' (partial)'}` : 'single pass' },
      )
    } else if (preview?.kind === 'redeem') {
      rows.push(
        { label: 'Repay', before: amount(preview.repayAssets) },
        { label: 'Withdraw collateral', before: amount(preview.requestedWithdrawCollateral, collateral) },
        { label: 'Net loan token out', before: amount(preview.netLoanTokenOut) },
        { label: 'Loop iterations', before: preview.usedLoop ? String(preview.loopIterations ?? '—') : 'single pass' },
      )
    }
    if (engine.cost) rows.push(
      { label: 'Net cost vs oracle', before: `${engine.cost.bps} bps` },
      { label: 'Largest vault conversion loss', before: `${engine.cost.roundingBps} bps` },
      { label: 'Vault slippage budget', before: `${values.mode === 'deposit' ? values.depositSlippageBps : values.redeemSlippageBps} bps` },
    )
    if (snapshot) rows.push({ label: 'Flash liquidity', before: amount(snapshot.maxFlashLoanAssets) }, { label: 'Market borrow liquidity', before: amount(snapshot.marketBorrowLiquidityAssets) })
    if (engine.constraints) rows.push({ label: 'Max debt at this flash size', before: amount(engine.constraints.maxTargetBorrowAssetsAtCurrentFlash) })
    const notes = [
      engine.strategy.result?.autoAdjustmentMessage,
      preview?.kind === 'deposit' ? preview.message : preview?.kind === 'redeem' ? preview.withdrawError ?? undefined : undefined,
    ].filter((n): n is string => !!n)
    return {
      loan, collateral,
      before: snapshot?.accrualPosition,
      after: engine.after,
      actions: draft.plan?.actions as BundlerExecutionAction[] | undefined,
      rawDetails: draft.plan && { actions: draft.plan.actions, authorization: draft.plan.authorization },
      rows,
      notes,
      warnings: [...draft.warnings, ...(engine.cost?.warnings ?? [])],
      error: (engine.route && !vaultRouteAvailable && !swapAvailable
        ? `This market needs the swap route, but Bundler3's ParaswapAdapter is not deployed on ${chainName(chainId)}.`
        : '') || engine.error || draft.error || engine.depositSizing.error || engine.strategy.error || engine.riskError,
      pending: engine.pending,
      stale: engine.stale,
      ready: !!draft.plan && !draft.error && !engine.riskError,
      routeLabel: route?.depositAssetRoute && snapshot
        ? describeDepositAssetRoute({ route: route.depositAssetRoute, loanTokenSymbol: loan.symbol, vaultAssetSymbol: route.assetSymbol ?? 'asset', vaultSymbol: collateral.symbol })
        : null,
      walletBalance: snapshot?.walletLoanTokenBalance,
      flashLiquidity: snapshot?.maxFlashLoanAssets,
      buildSteps: engine.buildSteps,
      account: engine.account,
    }
  }, [isFluid, fluid, protocol, pool, poolRows, values.depositSlippageBps, values.redeemSlippageBps, isEuler, euler, eulerRows, values.withdrawAll, isSwap, swap, engine, values.mode, psmExit, asyncRedeem, vaultRouteAvailable, swapAvailable, chainId])

  const { loan, collateral } = view

  // Leverage slider: leverage ≈ (wallet + flash) / wallet, bounded by LLTV and the flash/borrow liquidity.
  const toUnits = (v: string) => {
    try {
      return v ? parseUnits(v, loan.decimals) : 0n
    } catch {
      return 0n
    }
  }
  const walletIn = toUnits(values.walletAssets)
  const flashIn = toUnits(values.flashAssets)
  const lltvWad = view.before?.market.params.lltv
  const lltv = lltvWad != null ? Number(formatUnits(lltvWad, 18)) : 0.9
  const lltvMax = Math.max(1, Math.floor((1 / (1 - lltv)) * 0.97 * 10) / 10)
  const liquidityMax = walletIn > 0n && view.flashLiquidity != null ? 1 + Number(view.flashLiquidity) / Number(walletIn) : lltvMax
  const maxLeverage = Math.max(1, Math.min(lltvMax, liquidityMax))
  const sliderLeverage = walletIn > 0n ? 1 + Number(flashIn) / Number(walletIn) : 1
  const setLeverage = (target: number) => {
    if (walletIn === 0n) return
    const flash = (walletIn * BigInt(Math.round((target - 1) * 10_000))) / 10_000n
    form.setValue('flashAssets', flash > 0n ? formatUnits(flash, loan.decimals) : '')
    form.setValue('finalDeposit', '')
    form.setValue('finalBorrow', '')
  }

  const risk = useHealthConfirmation(isFluid ? fluid.plan?.worst.health : protocol ? pool.plan?.worst.health : isEuler ? euler.plan?.worst.health : view.after?.healthFactor, [view.account, values])
  const canExecute = !!view.account && view.ready && risk.ready && !view.pending && !flow.running
  const execute = async () => {
    if (!canExecute) return
    const steps = view.buildSteps(risk.accepted)
    risk.onChange(false)
    if (!steps.length) return
    const done = await flow.run(steps, { successMessage: values.mode === 'deposit' ? 'Leverage executed' : 'Deleverage executed' })
    if (done && direct && form.getValues('marketId') === values.marketId) {
      if (values.mode === 'deposit') {
        form.setValue('walletAssets', '')
        form.setValue('finalBorrow', '')
      } else if (values.withdrawAll) form.setValue('mode', 'deposit')
      else {
        form.setValue('repayAssets', '')
        form.setValue('withdrawCollateral', '')
      }
    }
  }
  const amountAction = (label: string, onClick: () => void) => (
    <button type="button" className="text-[10px] font-semibold uppercase text-primary" onClick={onClick}>{label}</button>
  )

  const picker = <MarketPicker chainId={chainId} routes={wallet.routes} value={blocked ? '' : values.marketId} onChange={(id) => {
    if (isFluid || id === 'fluid' || protocol || id === 'aave' || id === 'spark' || isEuler !== (id === 'euler')) form.reset({ ...defaultLeverageForm, marketId: id })
    else { form.setValue('marketId', id); form.setValue('route', 'vault') }
    flow.reset()
  }} />

  // Keep receipts and approval recovery visible if verification disables atomic execution.
  const venue = market === 'fluid' ? { pool: fluidVault, label: 'Fluid T1 #14' } : market && markets[market]
  const recovery = venue && <>
    {(isFluid || wallet.disabled) && !flow.steps.some(s => s.revoke) &&
      ([isFluid ? wsteth : weth, usdc] as const).flatMap(token => ([venue.pool, router] as const).map(spender =>
        <RevokeAllowance key={token + spender} chainId={chainId} flow={flow} token={token} spender={spender}
          decimals={token === usdc ? 6 : 18} label={`${token === usdc ? 'USDC' : isFluid ? 'wstETH' : 'WETH'} → ${spender === router ? 'Uniswap V3' : venue.label}`} />))}
    {protocol === 'aave' && <RevokeAllowance chainId={chainId} flow={flow} token={markets.aave.aToken} spender={ga} decimals={18} label="aWETH → GeneralAdapter1" />}
  </>
  if (venue && blocked) {
    const href = isFluid ? `/lend/fluid/1/${fluidVault}` : `/lend/${protocol}/1/${venue.pool}/${usdc}`
    return (
      <div className="space-y-4">
        <PageHeader title="Leverage workbench" />
        <div className="max-w-md space-y-3">
          {picker}
          <Alert><Info /><AlertDescription>
            {venue.label} {protocol === 'aave' ? 'opening and full exit require' : 'leverage requires'} an atomic wallet. {wallet.reason}
          </AlertDescription></Alert>
          {!view.account && <WalletButton />}
          {wallet.canRetry && <Button variant="outline" size="sm" onClick={() => wallet.retry()}>Check wallet again</Button>}
          <Link className="block text-xs text-primary underline" to={href}>Open the market for lending and repayment</Link>
          {(wallet.disabled || flow.steps.length > 0) && recovery}
          <TxSteps steps={flow.steps} chainId={chainId} />
        </div>
      </div>
    )
  }

  return (
    <div className="space-y-4">
      <PageHeader
        title="Leverage workbench"
        description={isFluid ? 'Use an existing wstETH / USDC NFT on Ethereum. Leverage requires an atomic wallet.' : protocol ? 'Use WETH as collateral for variable USDC debt on Ethereum. Each Pool step must pass its own health check.' : isEuler ? 'Use a dedicated Euler sub-account. The wallet receives all proceeds.' : 'Open, increase or unwind a leveraged position in a single Bundler3 transaction using Morpho flash loans.'}
        meta={view.routeLabel && <Badge variant="outline" className="h-5 gap-1 font-mono text-[11px]">{isSwap ? <ArrowRightLeft className="size-3" /> : <Repeat className="size-3" />}{view.routeLabel}</Badge>}
      />

      <div className="grid items-start gap-4 [&>*]:min-w-0 xl:grid-cols-[380px_minmax(0,1fr)]">
        <Card className="gap-0 py-0">
          <CardHeader className="space-y-3 border-b px-3 py-3 [.border-b]:pb-3">
            {picker}
            {!eoaPartial && <Tabs value={values.mode} onValueChange={(v) => { form.setValue('mode', v as LeverageForm['mode']); flow.reset() }}>
              <TabsList className="h-8 w-full">
                <TabsTrigger value="deposit" className="text-xs">Leverage</TabsTrigger>
                <TabsTrigger value="redeem" className="text-xs">Deleverage / exit</TabsTrigger>
              </TabsList>
            </Tabs>}
            {isFluid ? <div className="space-y-2 text-xs">
              <label className="block">Your T1 #14 NFT
                <select {...form.register('nftId')} className="mt-1 h-8 w-full rounded-md border bg-background px-2">
                  <option value="">Select an existing NFT</option>
                  {fluid.ids.map(id => <option key={id} value={id}>NFT #{id}</option>)}
                </select>
              </label>
              <Link className="text-primary underline" to={`/lend/fluid/1/${fluidVault}`}>Add collateral or create an NFT in Markets</Link>
              <p className="text-muted-foreground">Creating a position is a separate transaction. Cancelling leverage leaves the deposit in your NFT.</p>
            </div> : protocol ? <p className="text-xs text-muted-foreground">{eoaPartial
              ? 'Partial deleverage only. Opening and full exit require an atomic wallet.'
              : 'Single round · Requires an atomic wallet'}</p> : isEuler ? <TextField control={form.control} name="subId" label="EVC sub-account" suffix="1–255" /> : <ChoiceField
              control={form.control} name="route" label="Route"
              hint="Vault: deposit into / redeem from the ERC-4626 collateral (direct or via LitePSM). Swap: trade loan ↔ collateral through Velora — works for any collateral."
              options={[
                { value: 'vault', label: engine.route && !vaultRouteAvailable ? 'ERC-4626 (n/a)' : 'ERC-4626 / PSM' },
                { value: 'swap', label: swapAvailable ? 'Swap · Velora' : 'Swap (n/a)', disabled: !swapAvailable },
              ]}
            />}
          </CardHeader>
          <CardContent className="space-y-3 px-3 py-3">
            {direct ? (
              <>
                {values.mode === 'deposit' ? <>
                  {!isFluid && <TextField control={form.control} name="walletAssets" label="Wallet input" suffix="WETH" />}
                  <TextField control={form.control} name="finalBorrow" label="Borrow & sell" suffix="USDC"
                    hint={isFluid ? 'Borrow against your existing wstETH and resupply the minimum swap output.' : protocol ? 'Enter 0 WETH to borrow against existing collateral.' : `Minimum ${formatUnits(minimumDebt, 6)} USDC to cover full exit rounding and interest.`} />
                </> : <>
                  {!eoaPartial && <SwitchField control={form.control} name="withdrawAll" label="Full exit" />}
                  {!values.withdrawAll && <>
                    <TextField control={form.control} name="withdrawCollateral" label="Collateral to sell" suffix={isFluid ? 'wstETH' : 'WETH'} />
                    <TextField control={form.control} name="repayAssets" label={isFluid ? 'Fixed repayment' : 'Repayment cap'} suffix="USDC" />
                  </>}
                </>}
                {euler.plan && <p className="break-all font-mono text-[11px] text-muted-foreground">{euler.plan.account}</p>}
              </>
            ) : values.mode === 'deposit' ? (
              <>
                <TextField
                  control={form.control} name="walletAssets" label="Wallet input" suffix={loan.symbol}
                  hint="Loan token pulled from your wallet into the bundle (exact approval to GeneralAdapter1)."
                  action={view.walletBalance != null && amountAction(`Balance ${fmt.amount(view.walletBalance, loan.decimals, 4)}`, () => form.setValue('walletAssets', formatUnits(view.walletBalance!, loan.decimals)))}
                />
                {!isSwap && (
                  <ChoiceField control={form.control} name="depositFlashKind" label="Flash loan asset" hint="Borrow the loan token, or the vault shares themselves (useful when loan-token liquidity is thin)." options={[{ value: 'loan-token', label: `Loan token${loan.symbol ? ` (${loan.symbol})` : ''}` }, { value: 'vault-shares', label: `Vault shares${collateral.symbol ? ` (${collateral.symbol})` : ''}` }]} />
                )}
                {(isSwap || values.depositFlashKind === 'loan-token') && (
                  <div className="space-y-2 rounded-md border bg-muted/30 p-2.5">
                    <div className="flex items-center justify-between text-[11px]">
                      <span className="font-medium uppercase tracking-wide text-muted-foreground">Target leverage</span>
                      <span className="num text-sm font-semibold">{sliderLeverage.toFixed(2)}×</span>
                    </div>
                    <Slider min={1} max={maxLeverage} step={0.05} value={[Math.min(sliderLeverage, maxLeverage)]} disabled={walletIn === 0n} onValueChange={([v]) => setLeverage(v!)} />
                    <div className="num flex justify-between text-[10px] text-muted-foreground">
                      <span>1×</span>
                      <span>max {maxLeverage.toFixed(1)}× ({liquidityMax < lltvMax ? 'liquidity' : 'LLTV'})</span>
                    </div>
                  </div>
                )}
                <TextField
                  control={form.control} name="flashAssets" label="Flash loan size" suffix={!isSwap && values.depositFlashKind === 'vault-shares' ? collateral.symbol : loan.symbol}
                  hint={isSwap ? 'Borrowed back from the market at the end of the bundle to repay the flash loan.' : 'Leave blank to derive from the target fields below.'}
                />
                {!isSwap && (
                  <div className="grid grid-cols-2 gap-2">
                    <TextField control={form.control} name="finalDeposit" label="Total deposit" suffix={engine.route?.assetSymbol ?? loan.symbol} placeholder="auto" hint="Total vault-asset amount deposited in this bundle (after the PSM conversion on PSM routes). Blank = wallet + flash." />
                    <TextField control={form.control} name="finalBorrow" label="Final debt" suffix={loan.symbol} placeholder="auto" hint="Debt after execution. Blank = enough to repay the flash loan." />
                  </div>
                )}
              </>
            ) : (
              <>
                {!isSwap && (
                  <TextField control={form.control} name="repayAssets" label="Repay" suffix={loan.symbol} placeholder="all debt" hint="Blank repays all debt by shares."
                    action={view.before && <span className="num text-[10px] text-muted-foreground">Debt {fmt.amount(view.before.borrowAssets, loan.decimals, 4)}</span>} />
                )}
                <SwitchField control={form.control} name="withdrawAll" label={isSwap ? 'Sell all collateral (full exit)' : 'Withdraw all collateral'} />
                {!values.withdrawAll && (
                  <TextField control={form.control} name="withdrawCollateral" label={isSwap ? 'Collateral to sell' : 'Withdraw collateral'} suffix={collateral.symbol}
                    hint={isSwap ? 'Sold for loan token; proceeds repay debt (fully if they cover it).' : undefined}
                    action={view.before && amountAction(`Max ${fmt.amount(view.before.collateral, collateral.decimals, 4)}`, () => form.setValue('withdrawCollateral', formatUnits(view.before!.collateral, collateral.decimals)))} />
                )}
                {!isSwap && <ChoiceField control={form.control} name="redeemFlashKind" label="Flash loan asset" options={[{ value: 'loan-token', label: 'Loan token' }, { value: 'vault-shares', label: 'Vault shares' }]} />}
              </>
            )}
            <Collapsible>
              <CollapsibleTrigger className="group flex w-full items-center justify-between py-1 text-[11px] font-medium uppercase tracking-wide text-muted-foreground hover:text-foreground">
                Risk limits & execution <ChevronDown className="size-3.5 transition-transform group-data-[state=open]:rotate-180" />
              </CollapsibleTrigger>
              <CollapsibleContent className="space-y-3 pt-2">
                <div className="grid grid-cols-2 gap-2">
                  <TextField control={form.control} name="maxLtvAfter" label="Max LTV after" suffix="%" placeholder="none" />
                  <TextField control={form.control} name="minHealthAfter" label="Min health after" placeholder="none" />
                </div>
                <p className="text-[11px] text-muted-foreground">
                  Limits apply on every route using the minimum output. They do not apply when no debt remains.
                </p>
                <div className="grid grid-cols-3 gap-2">
                  {(isFluid || protocol) && <TextField control={form.control} name="swapSlippageBps" label="Swap slippage" suffix="bps" />}
                  {!direct && <>
                    {isSwap && <TextField control={form.control} name="swapSlippageBps" label="Swap slippage" suffix="bps" />}
                    {values.mode === 'deposit' ? (
                      <TextField control={form.control} name="depositSlippageBps" label={isSwap ? 'Borrow slip.' : 'Vault slippage'} suffix="bps" />
                    ) : (
                      <>
                        <TextField control={form.control} name="flashBufferBps" label="Flash buffer" suffix="bps" hint="Extra flash size to cover interest accrued before inclusion." />
                        <TextField control={form.control} name="redeemSlippageBps" label={isSwap ? 'Repay slip.' : 'Slippage'} suffix="bps" />
                      </>
                    )}
                  </>}
                  {(values.mode === 'deposit' || !isSwap) && <TextField control={form.control} name="deadlineMinutes" label="Deadline" suffix="min" />}
                </div>
                {!direct && <SwitchField control={form.control} name="autoRevoke" label="Auto-revoke authorization" hint="Revoke GeneralAdapter1's Morpho authorization at the end of the same transaction." />}
              </CollapsibleContent>
            </Collapsible>
          </CardContent>
        </Card>

        <div className="space-y-4">
          {!values.marketId ? (
            <Card className="items-center gap-2 border-dashed py-16 text-center shadow-none">
              <Info className="size-5 text-muted-foreground" />
              <p className="text-sm font-medium">Pick a market to build a leveraged position</p>
              <p className="max-w-md text-xs text-muted-foreground">
                {chainId === 1 && 'Aave Core and SparkLend support WETH / USDC. Euler supports eWETH-2 / eUSDC-2. Fluid T1 #14 supports existing wstETH / USDC NFTs with an atomic wallet. '}
                Morpho supports direct ERC-4626 deposits, LitePSM and Velora swaps. Custom PSM routes live in Settings.
              </p>
            </Card>
          ) : (
            <>
              {isEuler && (view.error === smallExit || view.warnings.includes(smallExit)) && (
                <Link className="text-xs text-primary underline" to={`/lend/euler/1/${dv}`}>Open eUSDC-2 for wallet repayment</Link>
              )}
              {isEuler && euler.revocations.map(step => (
                <Button key={step.label} type="button" variant="outline" className="h-auto whitespace-normal break-all"
                  disabled={flow.running} onClick={async () => {
                    await flow.run([step], { successMessage: 'Operator revoked' })
                    await euler.retry()
                  }}>{step.label}</Button>
              ))}
              {view.error && !view.pending && <Alert variant="destructive"><AlertTriangle /><AlertDescription>{view.error}{isFluid && <button className="underline" onClick={() => fluid.retry()}>Refresh</button>}{protocol && <button className="underline" onClick={() => pool.retry()}>Refresh</button>}{isEuler && <button className="underline" onClick={() => euler.retry()}>Refresh</button>}</AlertDescription></Alert>}
              <div className="grid gap-4 lg:grid-cols-2 [&>*]:min-w-0">
                <Section title={<span className="flex items-center gap-2">Position {view.pending && <Loader2 className="size-3 animate-spin" />}</span>}>
                  <Preview rows={isFluid || protocol ? poolRows.positions : isEuler ? eulerRows.positions : positionCompare(view.before, view.stale ? undefined : view.after, loan, collateral, limits)} className="bg-card" />
                  {view.stale && <p className="mt-2 text-[11px] text-muted-foreground">Waiting for fresh quotes; the result appears once they load.</p>}
                </Section>
                <Section title="Execution">
                  <div className="space-y-2">
                    <Preview rows={view.stale ? [{ label: 'Status', before: 'Waiting for fresh quotes…' }] : view.rows.length ? view.rows : [{ label: 'Status', before: view.pending ? 'Quoting…' : 'Enter amounts to build a plan' }]} className="bg-card" />
                    {view.notes.map((note) => <p key={note} className="rounded-md border border-warning/40 bg-warning/10 px-2.5 py-1.5 text-[11px] text-warning">{note}</p>)}
                    {!view.stale && view.after && view.after.borrowShares > 0n && (
                      <div className="flex items-center justify-between rounded-md border bg-card px-2.5 py-1.5 text-xs">
                        <span className="text-muted-foreground">Resulting health</span>
                        <HealthFactor value={view.after.healthFactor} minimum={limits.minHealthAfter} />
                      </div>
                    )}
                  </div>
                </Section>
              </div>

              {view.warnings.length > 0 && (
                <Alert><AlertTriangle /><AlertDescription><ul className="list-disc space-y-0.5 pl-4">{view.warnings.map((w) => <li key={w}>{w}</li>)}</ul></AlertDescription></Alert>
              )}

              <Card className="gap-0 py-0">
                <CardHeader className="flex-row items-center justify-between border-b px-3 py-2 [.border-b]:pb-2">
                  <CardTitle className="text-xs font-semibold uppercase tracking-wide text-muted-foreground">Bundle</CardTitle>
                  <span className="num text-[11px] text-muted-foreground">{isFluid ? 'Atomic wallet · Fluid and Uniswap V3' : protocol ? eoaPartial ? 'Morpho → Aave Core → Velora' : 'Atomic wallet · Pool and Uniswap V3' : isEuler ? (euler.plan && !euler.plan.inputs.sell ? 'EVC → Release collateral' : 'EVC → Direct pair → SwapVerifier') : view.actions ? `${view.actions.length} top-level actions · Bundler3 → GeneralAdapter1` : '—'}</span>
                </CardHeader>
                <CardContent className="space-y-3 px-3 py-3">
                  {view.actions && <ActionTree actions={view.actions} />}
                  {view.rawDetails != null && (
                    <Collapsible>
                      <CollapsibleTrigger className="group flex items-center gap-1 text-[11px] text-muted-foreground hover:text-foreground">
                        {isFluid ? 'Fluid calls & permissions' : protocol ? 'Pool calls & permissions' : isEuler ? 'EVC calls & permissions' : 'Raw actions & typed data'} <ChevronDown className="size-3 transition-transform group-data-[state=open]:rotate-180" />
                      </CollapsibleTrigger>
                      <CollapsibleContent>
                        <pre className="mt-2 max-h-72 max-w-full overflow-auto rounded-md border bg-muted/30 p-2 font-mono text-[10px] leading-relaxed">{stringifyForDisplay(view.rawDetails)}</pre>
                      </CollapsibleContent>
                    </Collapsible>
                  )}
                  <Separator />
                  {market ? <>
                    {wallet.disabled && <p role="alert" className="text-xs text-destructive">{wallet.reason}</p>}
                    {recovery}
                  </> : isEuler ? <RevokeAllowance chainId={chainId} flow={flow} token={weth} spender={cv} decimals={18} label="WETH → eWETH-2" />
                    : <RevokeAllowance chainId={chainId} flow={flow} token={swap.detail.loanToken}
                    spender={requireMorpho(chainId).bundler3.generalAdapter1} decimals={swap.detail.loan?.decimals}
                    label={`${swap.detail.loan?.symbol ?? 'Loan'} → GeneralAdapter1`} />}
                  {(values.mode === 'deposit' || !values.withdrawAll) && (
                    <p className="text-xs text-warning">
                      If you change your position elsewhere after signing, this transaction may still execute. We’ll check and report the actual result after it settles.
                    </p>
                  )}
                  {view.ready && !view.pending && risk.error && <p className="text-xs text-destructive">{risk.error}</p>}
                  {view.ready && !view.pending && <HealthConfirmation risk={risk} disabled={flow.running} />}
                  <TxSteps steps={flow.steps} chainId={chainId} />
                  {view.account ? (
                    <Button className="h-9 w-full" disabled={!canExecute} onClick={execute}>
                      {flow.running ? 'Confirm in wallet…' : view.pending ? 'Updating preview…' : values.mode === 'deposit' ? 'Sign & execute leverage' : 'Sign & execute deleverage'}
                    </Button>
                  ) : <div className="[&>button]:h-9 [&>button]:w-full"><WalletButton /></div>}
                  <p className="text-[11px] leading-relaxed text-muted-foreground">
                    {isFluid ? 'Exact approvals and resets are included in one atomic transaction. No NFT transfer or operator approval.' : protocol ? eoaPartial ? 'Only a verified partial repayment can use an independent exact approval.' : 'Requires an atomic wallet. Check approvals and your position if execution is interrupted. No credit delegation.'
                      : isEuler ? 'The quote and account are rechecked before each signature. Opening uses an exact WETH approval followed by one EVC batch. Revoke any unused approval after cancellation.' : <>
                    {isSwap ? 'The swap is requoted' : 'State, nonce and vault quotes are refreshed'} right before signing. You sign a Morpho authorization for GeneralAdapter1 (off-chain) and send one transaction{values.autoRevoke ? '; the authorization is revoked at the end of the same transaction' : ''}.</>}
                  </p>
                </CardContent>
              </Card>
            </>
          )}
        </div>
      </div>
    </div>
  )
}

function ActionTree({ actions, depth = 0 }: { actions: BundlerExecutionAction[]; depth?: number }) {
  return (
    <ol className={depth ? 'mt-1 space-y-1 border-l pl-3' : 'space-y-1'}>
      {actions.map((action, i) => {
        const { type, children } = actionLabel(action)
        return (
          <li key={i} className="text-xs">
            <div className="flex items-center gap-2 rounded border bg-muted/30 px-2 py-1">
              <span className="num w-4 text-right text-muted-foreground">{i + 1}</span>
              <span className="font-mono text-[11px]">{type}</span>
              {children.length > 0 && <span className="text-[10px] text-muted-foreground">callback · {children.length} actions</span>}
            </div>
            {children.length > 0 && <ActionTree actions={children} depth={depth + 1} />}
          </li>
        )
      })}
    </ol>
  )
}
