import type { AccrualPosition } from '@morpho-org/blue-sdk'
import { AlertTriangle, ChevronDown, Info, Loader2, Repeat } from 'lucide-react'
import { useEffect, useMemo } from 'react'
import { useForm, useWatch } from 'react-hook-form'
import { useSearchParams } from 'react-router'
import { formatUnits, parseUnits } from 'viem'
import { useChainId } from 'wagmi'
import { formatPrice } from '@/components/blue/MarketActionPanel'
import { HealthFactor, PageHeader, Section, toneClass, healthTone } from '@/components/data/display'
import { WalletButton } from '@/components/layout/WalletButton'
import { ChoiceField, SwitchField, TextField } from '@/components/leverage/fields'
import { MarketPicker } from '@/components/leverage/MarketPicker'
import { Preview, type PreviewRow } from '@/components/tx/Preview'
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
import { defaultLeverageForm, useLeverageEngine, type LeverageForm } from '@/lib/leverage/useLeverageEngine'
import { describeDepositAssetRoute, stringifyForDisplay } from '@/lib/leverage/utils'
import { isRawBundlerAction, type BundlerExecutionAction } from '@/lib/leverage/depositFunding'
import { useTxFlow } from '@/lib/tx/useTxFlow'

function leverageOf(position: AccrualPosition | undefined) {
  const value = position?.collateralValue
  if (!position || value == null || value === 0n) return null
  const equity = value - position.borrowAssets
  return equity > 0n ? Number(value) / Number(equity) : null
}

function positionCompare(before: AccrualPosition | undefined, after: AccrualPosition | undefined, loan: { symbol: string; decimals: number }, collateral: { symbol: string; decimals: number }): PreviewRow[] {
  const row = (label: string, read: (p: AccrualPosition) => string, tone?: (p: AccrualPosition) => string | undefined): PreviewRow => {
    const b = before ? read(before) : '—'
    const a = after ? read(after) : undefined
    return { label, before: b, after: a, changed: a != null && a !== b, tone: after && tone ? tone(after) : undefined }
  }
  const lev = (p: AccrualPosition) => {
    const l = leverageOf(p)
    return l == null ? '—' : `${l.toFixed(2)}×`
  }
  return [
    row('Collateral', (p) => `${fmt.exact(p.collateral, collateral.decimals, 4)} ${collateral.symbol}`),
    row('Debt', (p) => `${fmt.exact(p.borrowAssets, loan.decimals, 4)} ${loan.symbol}`),
    row('Leverage', lev),
    row('LTV / LLTV', (p) => `${fmt.wadPct(p.ltv ?? 0n)} / ${fmt.wadPct(p.market.params.lltv, 1)}`),
    row('Health factor', (p) => (p.borrowShares === 0n ? '∞' : fmt.wad(p.healthFactor)), (p) => (p.borrowShares === 0n ? undefined : toneClass[healthTone(p.healthFactor)])),
    row('Liquidation price', (p) => (p.borrowShares === 0n ? '—' : `${formatPrice(oraclePrice(p.liquidationPrice, loan.decimals, collateral.decimals))}`)),
    row('Borrow APY', (p) => fmt.pct(p.market.borrowApy)),
  ]
}

function actionSummary(action: BundlerExecutionAction) {
  if (isRawBundlerAction(action)) return { type: action.args[4] ?? 'rawCall', detail: action.args[0] }
  return { type: action.type, detail: '' }
}

export function Leverage() {
  const [params, setParams] = useSearchParams()
  const walletChain = useChainId()
  const chainId = Number(params.get('chain')) || walletChain
  const form = useForm<LeverageForm>({ defaultValues: { ...defaultLeverageForm, marketId: params.get('market') ?? '' } })
  const values = useWatch({ control: form.control }) as LeverageForm
  const engine = useLeverageEngine(chainId, values)
  const flow = useTxFlow(chainId)
  const { snapshot, draft, route } = engine

  useEffect(() => {
    if (values.marketId && values.marketId !== params.get('market')) setParams({ chain: String(chainId), market: values.marketId }, { replace: true })
  }, [values.marketId, chainId, params, setParams])

  const loan = { symbol: snapshot?.loanTokenSymbol ?? '', decimals: snapshot?.loanTokenDecimals ?? 18 }
  const collateral = { symbol: snapshot?.collateralTokenSymbol ?? '', decimals: snapshot?.collateralTokenDecimals ?? 18 }
  const preview = draft.executionPreview
  const before = snapshot?.accrualPosition
  const after = preview?.kind === 'deposit' ? preview.finalPosition : preview?.kind === 'redeem' ? preview.afterWithdrawPosition ?? preview.afterRepayPosition : undefined

  // Leverage slider (loan-token flash mode): leverage ≈ (wallet + flash) / wallet, bounded by LLTV and flash liquidity.
  const walletIn = useMemo(() => {
    try {
      return values.walletAssets ? parseUnits(values.walletAssets, loan.decimals) : 0n
    } catch {
      return 0n
    }
  }, [values.walletAssets, loan.decimals])
  const lltv = snapshot ? Number(formatUnits(snapshot.marketParams.lltv, 18)) : 0.9
  const lltvMax = Math.max(1, Math.floor((1 / (1 - lltv)) * 0.97 * 10) / 10)
  const liquidityMax = walletIn > 0n && snapshot ? 1 + Number(snapshot.maxFlashLoanAssets) / Number(walletIn) : lltvMax
  const maxLeverage = Math.max(1, Math.min(lltvMax, liquidityMax))
  const flashIn = (() => {
    try {
      return values.flashAssets ? parseUnits(values.flashAssets, loan.decimals) : 0n
    } catch {
      return 0n
    }
  })()
  const sliderLeverage = walletIn > 0n ? 1 + Number(flashIn) / Number(walletIn) : 1
  const setLeverage = (target: number) => {
    if (walletIn === 0n) return
    const flash = (walletIn * BigInt(Math.round((target - 1) * 10_000))) / 10_000n
    form.setValue('flashAssets', flash > 0n ? formatUnits(flash, loan.decimals) : '')
    form.setValue('finalDeposit', '')
    form.setValue('finalBorrow', '')
  }

  const canExecute = !!engine.account && !!draft.plan && !draft.error && engine.risk.ok && !engine.pending && !flow.running
  const execute = async () => {
    const steps = engine.buildSteps()
    if (steps.length) await flow.run(steps, { successMessage: values.mode === 'deposit' ? 'Leverage position opened' : 'Position deleveraged' })
  }

  const routeLabel = route?.depositAssetRoute && snapshot
    ? describeDepositAssetRoute({ route: route.depositAssetRoute, loanTokenSymbol: loan.symbol, vaultAssetSymbol: route.assetSymbol ?? 'asset', vaultSymbol: collateral.symbol })
    : null

  return (
    <div className="space-y-4">
      <PageHeader
        title="Leverage workbench"
        description="Open, increase or unwind a leveraged ERC-4626 position in a single Bundler3 transaction using Morpho flash loans."
        meta={routeLabel && <Badge variant="outline" className="h-5 gap-1 font-mono text-[11px]"><Repeat className="size-3" />{routeLabel}</Badge>}
      />

      <div className="grid items-start gap-4 xl:grid-cols-[380px_minmax(0,1fr)]">
        <Card className="gap-0 py-0">
          <CardHeader className="space-y-3 border-b px-3 py-3 [.border-b]:pb-3">
            <MarketPicker chainId={chainId} value={values.marketId} onChange={(id) => form.setValue('marketId', id)} />
            <Tabs value={values.mode} onValueChange={(v) => { form.setValue('mode', v as LeverageForm['mode']); flow.reset() }}>
              <TabsList className="h-8 w-full">
                <TabsTrigger value="deposit" className="text-xs">Leverage</TabsTrigger>
                <TabsTrigger value="redeem" className="text-xs">Deleverage / exit</TabsTrigger>
              </TabsList>
            </Tabs>
          </CardHeader>
          <CardContent className="space-y-3 px-3 py-3">
            {values.mode === 'deposit' ? (
              <>
                <TextField
                  control={form.control} name="walletAssets" label="Wallet input" suffix={loan.symbol}
                  hint="Loan token pulled from your wallet into the bundle (requires an exact approval to GeneralAdapter1)."
                  action={snapshot && <button type="button" className="text-[10px] font-semibold uppercase text-primary" onClick={() => form.setValue('walletAssets', formatUnits(snapshot.walletLoanTokenBalance, loan.decimals))}>Balance {fmt.amount(snapshot.walletLoanTokenBalance, loan.decimals, 4)}</button>}
                />
                <ChoiceField control={form.control} name="depositFlashKind" label="Flash loan asset" hint="Borrow the loan token, or the vault shares themselves (useful when loan-token liquidity is thin)." options={[{ value: 'loan-token', label: `Loan token${loan.symbol ? ` (${loan.symbol})` : ''}` }, { value: 'vault-shares', label: `Vault shares${collateral.symbol ? ` (${collateral.symbol})` : ''}` }]} />
                {values.depositFlashKind === 'loan-token' && (
                  <div className="space-y-2 rounded-md border bg-muted/30 p-2.5">
                    <div className="flex items-center justify-between text-[11px]">
                      <span className="font-medium uppercase tracking-wide text-muted-foreground">Target leverage</span>
                      <span className="num text-sm font-semibold">{sliderLeverage.toFixed(2)}×</span>
                    </div>
                    <Slider min={1} max={maxLeverage} step={0.05} value={[Math.min(sliderLeverage, maxLeverage)]} disabled={walletIn === 0n} onValueChange={([v]) => setLeverage(v!)} />
                    <div className="flex justify-between text-[10px] text-muted-foreground num">
                      <span>1×</span>
                      <span>max {maxLeverage.toFixed(1)}× ({liquidityMax < lltvMax ? 'flash liquidity' : 'LLTV'})</span>
                    </div>
                  </div>
                )}
                <TextField control={form.control} name="flashAssets" label="Flash loan size" suffix={values.depositFlashKind === 'vault-shares' ? collateral.symbol : loan.symbol}
                  hint="Leave blank to derive from the target fields below."
                  action={snapshot && <button type="button" className="text-[10px] font-semibold uppercase text-primary" onClick={() => form.setValue('flashAssets', values.depositFlashKind === 'vault-shares' ? formatUnits(snapshot.maxWrappedFlashLoanShares, collateral.decimals) : formatUnits(snapshot.maxFlashLoanAssets, loan.decimals))}>Max</button>} />
                <div className="grid grid-cols-2 gap-2">
                  <TextField control={form.control} name="finalDeposit" label="Total deposit" suffix={loan.symbol} placeholder="auto" hint="Total amount deposited into the vault in this bundle (loan-token units). Blank = wallet + flash." />
                  <TextField control={form.control} name="finalBorrow" label="Final debt" suffix={loan.symbol} placeholder="auto" hint="Debt after execution. Blank = enough to repay the flash loan." />
                </div>
                <Collapsible>
                  <CollapsibleTrigger className="group flex w-full items-center justify-between py-1 text-[11px] font-medium uppercase tracking-wide text-muted-foreground hover:text-foreground">
                    Risk limits & execution <ChevronDown className="size-3.5 transition-transform group-data-[state=open]:rotate-180" />
                  </CollapsibleTrigger>
                  <CollapsibleContent className="space-y-3 pt-2">
                    <div className="grid grid-cols-2 gap-2">
                      <TextField control={form.control} name="maxLtvAfter" label="Max LTV after" suffix="%" placeholder="none" />
                      <TextField control={form.control} name="minHealthAfter" label="Min health after" placeholder="none" />
                    </div>
                    <div className="grid grid-cols-2 gap-2">
                      <TextField control={form.control} name="depositSlippageBps" label="Vault slippage" suffix="bps" hint="Max share price deviation accepted for the ERC-4626 deposit." />
                      <TextField control={form.control} name="deadlineMinutes" label="Auth deadline" suffix="min" />
                    </div>
                    <SwitchField control={form.control} name="autoRevoke" label="Auto-revoke authorization" hint="Revoke GeneralAdapter1's Morpho authorization at the end of the same transaction." />
                  </CollapsibleContent>
                </Collapsible>
              </>
            ) : (
              <>
                <TextField control={form.control} name="repayAssets" label="Repay" suffix={loan.symbol} placeholder="all debt"
                  hint="Blank repays all debt by shares."
                  action={snapshot && <span className="text-[10px] text-muted-foreground num">Debt {fmt.amount(snapshot.borrowAssets, loan.decimals, 4)}</span>} />
                <SwitchField control={form.control} name="withdrawAll" label="Withdraw all collateral" />
                {!values.withdrawAll && <TextField control={form.control} name="withdrawCollateral" label="Withdraw collateral" suffix={collateral.symbol} />}
                <ChoiceField control={form.control} name="redeemFlashKind" label="Flash loan asset" options={[{ value: 'loan-token', label: 'Loan token' }, { value: 'vault-shares', label: 'Vault shares' }]} />
                <Collapsible>
                  <CollapsibleTrigger className="group flex w-full items-center justify-between py-1 text-[11px] font-medium uppercase tracking-wide text-muted-foreground hover:text-foreground">
                    Execution <ChevronDown className="size-3.5 transition-transform group-data-[state=open]:rotate-180" />
                  </CollapsibleTrigger>
                  <CollapsibleContent className="space-y-3 pt-2">
                    <div className="grid grid-cols-3 gap-2">
                      <TextField control={form.control} name="flashBufferBps" label="Flash buffer" suffix="bps" hint="Extra flash size to cover interest accrued before inclusion." />
                      <TextField control={form.control} name="redeemSlippageBps" label="Slippage" suffix="bps" />
                      <TextField control={form.control} name="deadlineMinutes" label="Deadline" suffix="min" />
                    </div>
                    <SwitchField control={form.control} name="autoRevoke" label="Auto-revoke authorization" />
                  </CollapsibleContent>
                </Collapsible>
              </>
            )}
          </CardContent>
        </Card>

        <div className="space-y-4">
          {!values.marketId ? (
            <Card className="items-center gap-2 border-dashed py-16 text-center shadow-none">
              <Info className="size-5 text-muted-foreground" />
              <p className="text-sm font-medium">Pick a market with ERC-4626 collateral</p>
              <p className="max-w-md text-xs text-muted-foreground">Direct (vault asset = loan token) and LitePSM routes (e.g. USDC → USDS → sUSDS) are supported. Custom PSM routes can be added in Settings.</p>
            </Card>
          ) : (
            <>
              {(engine.error || draft.error || engine.depositSizing.error || engine.strategy.error) && !engine.pending && (
                <Alert variant="destructive"><AlertTriangle /><AlertDescription>{engine.error || draft.error || engine.depositSizing.error || engine.strategy.error}</AlertDescription></Alert>
              )}
              <div className="grid gap-4 lg:grid-cols-2">
                <Section title={<span className="flex items-center gap-2">Position {engine.pending && <Loader2 className="size-3 animate-spin" />}</span>}>
                  <Preview rows={positionCompare(before, after, loan, collateral)} className="bg-card" />
                </Section>
                <Section title="Execution">
                  <ExecutionDetails engine={engine} loan={loan} collateral={collateral} />
                </Section>
              </div>

              {draft.warnings.length > 0 && (
                <Alert><AlertTriangle /><AlertDescription><ul className="list-disc space-y-0.5 pl-4">{draft.warnings.map((w) => <li key={w}>{w}</li>)}</ul></AlertDescription></Alert>
              )}
              {!engine.risk.ok && engine.risk.error && <Alert variant="destructive"><AlertDescription>{engine.risk.error}</AlertDescription></Alert>}

              <Card className="gap-0 py-0">
                <CardHeader className="flex-row items-center justify-between border-b px-3 py-2 [.border-b]:pb-2">
                  <CardTitle className="text-xs font-semibold uppercase tracking-wide text-muted-foreground">Bundle</CardTitle>
                  <span className="text-[11px] text-muted-foreground num">{draft.plan ? `${draft.plan.actions.length} actions · Bundler3 → GeneralAdapter1` : '—'}</span>
                </CardHeader>
                <CardContent className="space-y-3 px-3 py-3">
                  {draft.plan && (
                    <ol className="grid gap-1 text-xs sm:grid-cols-2">
                      {(draft.plan.actions as BundlerExecutionAction[]).map((action, i) => {
                        const { type, detail } = actionSummary(action)
                        return (
                          <li key={i} className="flex items-center gap-2 rounded border bg-muted/30 px-2 py-1">
                            <span className="num w-4 text-right text-muted-foreground">{i + 1}</span>
                            <span className="font-mono text-[11px]">{type}</span>
                            {detail && <span className="truncate font-mono text-[10px] text-muted-foreground">{detail}</span>}
                          </li>
                        )
                      })}
                    </ol>
                  )}
                  {draft.plan && (
                    <Collapsible>
                      <CollapsibleTrigger className="group flex items-center gap-1 text-[11px] text-muted-foreground hover:text-foreground">
                        Raw actions & typed data <ChevronDown className="size-3 transition-transform group-data-[state=open]:rotate-180" />
                      </CollapsibleTrigger>
                      <CollapsibleContent>
                        <pre className="mt-2 max-h-72 overflow-auto rounded-md border bg-muted/30 p-2 font-mono text-[10px] leading-relaxed">{stringifyForDisplay({ actions: draft.plan.actions, authorization: draft.plan.authorization })}</pre>
                      </CollapsibleContent>
                    </Collapsible>
                  )}
                  <Separator />
                  <TxSteps steps={flow.steps} chainId={chainId} />
                  {engine.account ? (
                    <Button className="h-9 w-full" disabled={!canExecute} onClick={execute}>
                      {flow.running ? 'Confirm in wallet…' : engine.pending ? 'Updating preview…' : values.mode === 'deposit' ? 'Sign & execute leverage' : 'Sign & execute deleverage'}
                    </Button>
                  ) : <div className="[&>button]:h-9 [&>button]:w-full"><WalletButton /></div>}
                  <p className="text-[11px] leading-relaxed text-muted-foreground">
                    State, nonce and vault quotes are refreshed right before signing. You sign one Morpho authorization for GeneralAdapter1 (off-chain) and send one transaction{values.autoRevoke ? '; the authorization is revoked at the end of the same transaction' : ''}.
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

function ExecutionDetails({ engine, loan, collateral }: { engine: ReturnType<typeof useLeverageEngine>; loan: { symbol: string; decimals: number }; collateral: { symbol: string; decimals: number } }) {
  const { draft, snapshot, constraints, strategy } = engine
  const preview = draft.executionPreview
  const rows: PreviewRow[] = []
  const amount = (v: bigint | undefined, t = loan) => (v == null ? '—' : `${fmt.exact(v, t.decimals, 4)} ${t.symbol}`)
  if (preview?.kind === 'deposit') {
    const flashToken = preview.flashAssetKind === 'vault-shares' ? collateral : loan
    rows.push(
      { label: 'Wallet in', before: amount(preview.walletAssetsIn) },
      { label: 'Flash loan', before: amount(preview.flashAssets, flashToken) },
      { label: 'Deposited into vault', before: amount(preview.totalDepositAssets) },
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
  if (snapshot) {
    rows.push(
      { label: 'Flash liquidity', before: amount(snapshot.maxFlashLoanAssets) },
      { label: 'Market borrow liquidity', before: amount(snapshot.marketBorrowLiquidityAssets) },
    )
  }
  if (constraints) rows.push({ label: 'Max debt at this flash size', before: amount(constraints.maxTargetBorrowAssetsAtCurrentFlash) })
  return (
    <div className="space-y-2">
      <Preview rows={rows.length ? rows : [{ label: 'Status', before: engine.isLoading ? 'Loading market…' : 'Enter amounts to build a plan' }]} className="bg-card" />
      {strategy.result?.autoAdjustmentMessage && <p className="rounded-md border border-warning/40 bg-warning/10 px-2.5 py-1.5 text-[11px] text-warning">{strategy.result.autoAdjustmentMessage}</p>}
      {preview?.kind === 'deposit' && preview.message && <p className="text-[11px] text-muted-foreground">{preview.message}</p>}
      {preview?.kind === 'redeem' && preview.withdrawError && <p className="text-[11px] text-destructive">{preview.withdrawError}</p>}
      {preview?.kind === 'deposit' && preview.finalPosition.borrowShares > 0n && (
        <div className="flex items-center justify-between rounded-md border bg-card px-2.5 py-1.5 text-xs">
          <span className="text-muted-foreground">Resulting health</span>
          <HealthFactor value={preview.finalPosition.healthFactor} />
        </div>
      )}
    </div>
  )
}
