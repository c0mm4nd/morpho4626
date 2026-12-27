import type { AccrualPosition } from '@morpho-org/blue-sdk'
import { fetchAccrualPosition } from '@morpho-org/blue-sdk-viem'
import { usePublicClient } from 'wagmi'
import { guardedSteps, latestBlock } from '@/lib/tx/guarded'
import { ChartNoAxesCombined } from 'lucide-react'
import { useMemo, useState } from 'react'
import { Link } from 'react-router'
import { formatUnits, zeroAddress } from 'viem'
import { HealthFactor, healthTone, toneClass } from '@/components/data/display'
import { AmountInput, parseAmount } from '@/components/tx/AmountInput'
import { HealthConfirmation, useHealthConfirmation } from '@/components/tx/HealthConfirmation'
import { MaxRepaymentNotice } from '@/components/tx/MaxRepaymentNotice'
import { Preview, type PreviewRow } from '@/components/tx/Preview'
import { RevokeAllowance } from '@/components/tx/RevokeAllowance'
import { TxSteps } from '@/components/tx/TxSteps'
import { Button } from '@/components/ui/button'
import { Card, CardContent, CardHeader } from '@/components/ui/card'
import { Tabs, TabsList, TabsTrigger } from '@/components/ui/tabs'
import { ToggleGroup, ToggleGroupItem } from '@/components/ui/toggle-group'
import { marketActionLabels, maxAmount, planMarketAction, type MarketAction } from '@/lib/blue/marketActions'
import { checkConfirmedPosition, positionGuard } from '@/lib/blue/positionGuard'
import type { useMarketDetail } from '@/lib/blue/useMarketDetail'
import { fmt, oraclePrice } from '@/lib/format'
import { format } from '@morpho-org/morpho-ts'
import { useTxFlow } from '@/lib/tx/useTxFlow'
import { WalletButton } from '@/components/layout/WalletButton'
import { chainCapabilities } from '@/lib/chains'

type Detail = ReturnType<typeof useMarketDetail>
type Mode = 'lend' | 'borrow'

const modeActions: Record<Mode, MarketAction[]> = {
  lend: ['supply', 'withdraw'],
  borrow: ['supplyCollateral', 'borrow', 'repay', 'withdrawCollateral'],
}
const shortLabels: Partial<Record<MarketAction, string>> = { supplyCollateral: 'Collateral +', withdrawCollateral: 'Collateral −' }

/** Shared risk cells: LTV rounds up, health floors, an extra decimal near the line (see fmt.ltv / fmt.hf). */
export const ltvText = (p: AccrualPosition, digits?: number, maximum?: bigint) =>
  `${p.borrowShares === 0n ? '0.00%' : fmt.ltv(p.ltv, p.market.params.lltv, digits, maximum)} / ${fmt.limit(p.market.params.lltv)}`
export const hfText = (p: AccrualPosition, digits?: number, minimum?: bigint) => (p.borrowShares === 0n ? '∞' : fmt.hf(p.healthFactor, digits, minimum))

const precision = (s: string) => s.match(/^\d+\.(\d+)/)?.[1].length ?? 0

/** Adds decimals (up to WAD precision) until two renderings of a changed risk value differ. */
export function revealDifference<T>(before: T, after: T, render: (value: T, digits: number) => string): [string, string] {
  for (let digits = 4; digits <= 18; digits++) {
    const [b, a] = [render(before, digits), render(after, digits)]
    if (b !== a) {
      const shared = Math.max(precision(b), precision(a))
      return shared > digits ? [render(before, shared), render(after, shared)] : [b, a]
    }
  }
  return [render(before, 18), render(after, 18)]
}

export function positionRows(detail: Detail, position: AccrualPosition | undefined, next: AccrualPosition | undefined): PreviewRow[] {
  const { loan, collateral } = detail
  // `raw` decides whether a row changed, so a move hidden by display rounding (e.g. LTV 91.496% → 91.500%)
  // still renders as a change.
  const row = (label: string, read: (p: AccrualPosition) => string, raw: (p: AccrualPosition) => bigint | null | undefined, toneFor?: (p: AccrualPosition) => string | undefined, precise?: (p: AccrualPosition, digits: number) => string): PreviewRow => {
    const before = position ? read(position) : '—'
    const after = next ? read(next) : undefined
    const changed = !!position && !!next && (after !== before || raw(position) !== raw(next))
    // A real change that still renders identically gets decimals added until the two values differ.
    const align = position?.borrowShares && next?.borrowShares && precision(before) !== precision(after ?? '')
    if (changed && precise && position && next && (after === before || align)) {
      const [b, a] = revealDifference(position, next, precise)
      return { label, before: b, after: a, changed, tone: toneFor ? toneFor(next) : undefined }
    }
    return { label, before, after, changed, tone: next && toneFor ? toneFor(next) : undefined }
  }
  const hfTone = (p: AccrualPosition) => (p.borrowShares === 0n ? undefined : toneClass[healthTone(p.healthFactor)])
  const supplied = row('Supplied', (p) => `${fmt.exact(p.supplyAssets, loan?.decimals, 4)} ${loan?.symbol ?? ''}`, (p) => p.supplyAssets)
  // Idle markets have no collateral or borrowing: only the supply row is meaningful.
  if ((position ?? next)?.market.params.collateralToken === zeroAddress) return [supplied]
  return [
    supplied,
    row('Collateral', (p) => `${fmt.exact(p.collateral, collateral?.decimals, 4)} ${collateral?.symbol ?? ''}`, (p) => p.collateral),
    row('Borrowed', (p) => `${fmt.exact(p.borrowAssets, loan?.decimals, 4)} ${loan?.symbol ?? ''}`, (p) => p.borrowAssets),
    row('LTV / LLTV', (p) => ltvText(p), (p) => p.ltv, undefined, (p, d) => ltvText(p, d)),
    row('Health factor', (p) => hfText(p), (p) => (p.borrowShares === 0n ? undefined : p.healthFactor), hfTone, (p, d) => hfText(p, d)),
  ]
}

export function MarketActionPanel({ detail, chainId }: { detail: Detail; chainId: number }) {
  const [mode, setMode] = useState<Mode>('lend')
  const [action, setAction] = useState<MarketAction>('supply')
  const [value, setValue] = useState('')
  const [isMax, setIsMax] = useState(false)
  const flow = useTxFlow(chainId)
  const client = usePublicClient({ chainId })
  const { position, user, morpho, loan, collateral } = detail

  const usesCollateral = action === 'supplyCollateral' || action === 'withdrawCollateral'
  const token = usesCollateral ? collateral : loan
  // A refresh can accrue interest while Max is selected. Keep the input and
  // the all-shares plan in sync until the user edits the amount.
  const displayed = action === 'repay' && isMax && position && loan ? formatUnits(position.borrowAssets, loan.decimals) : value
  const amount = parseAmount(displayed, token?.decimals)

  const plan = useMemo(() => !detail.error && position && user
    ? planMarketAction({
      action, position, user, morpho, amount: amount ?? 0n, isMax,
      loanBalance: detail.loanBalance, collateralBalance: detail.collateralBalance,
    })
    : undefined, [detail.error, action, position, user, morpho, amount, isMax, detail.loanBalance, detail.collateralBalance])

  const max = position ? maxAmount(action, position, detail.loanBalance, detail.collateralBalance) : undefined
  const balance = ({
    supply: detail.loanBalance,
    repay: detail.loanBalance,
    supplyCollateral: detail.collateralBalance,
    withdraw: position?.supplyAssets,
    withdrawCollateral: position?.collateral,
    borrow: position?.maxBorrowableAssets,
  } satisfies Record<MarketAction, bigint | undefined>)[action]
  const balanceLabel = ({ supply: 'Wallet', repay: 'Wallet', supplyCollateral: 'Wallet', withdraw: 'Supplied', withdrawCollateral: 'Deposited', borrow: 'Available' })[action]

  const selectMode = (next: Mode) => {
    setMode(next)
    setAction(modeActions[next][0]!)
    setValue('')
    flow.reset()
  }

  const guarded = action === 'borrow' || action === 'withdrawCollateral'
  const risk = useHealthConfirmation(plan?.health, [chainId, position?.market.id, user, action, value, isMax])
  const ready = !!plan?.steps.length && !flow.running && (!guarded || risk.ready)
  const submit = async () => {
    if (!ready || !plan || !position || !user || !client || !amount) return
    const beforeSign = positionGuard(client, chainId, user, position)
    const steps = guarded ? guardedSteps(plan, async () => {
      const blockNumber = await latestBlock(client)
      const [fresh, block] = await Promise.all([
        fetchAccrualPosition(user, position.market.id, client, { chainId, blockNumber }),
        client.getBlock({ blockNumber }),
      ])
      checkConfirmedPosition(position, fresh)
      const rebuilt = planMarketAction({ action, position: fresh.accrueInterest(block.timestamp), user, morpho, amount, isMax })
      await beforeSign()
      return rebuilt
    }, risk.accepted) : plan.steps.map(step =>
      // A post-repayment revoke must still work after the position changes.
      step.kind === 'call' || step.kind === 'repayAll' || (step.kind === 'approve' && step.amount > 0n) ? { ...step, beforeSign } : step)
    const ok = await flow.run(steps, { successMessage: `${marketActionLabels[action]} complete` })
    if (ok) {
      setValue('')
      setIsMax(false)
    }
  }

  return (
    <Card className="gap-0 py-0">
      <CardHeader className="border-b px-3 py-2.5 [.border-b]:pb-2.5">
        <Tabs value={mode} onValueChange={(v) => selectMode(v as Mode)}>
          <TabsList className="h-8 w-full">
            <TabsTrigger value="lend" className="text-xs">Lend</TabsTrigger>
            {/* Idle markets (no collateral token) can only be supplied to. */}
            {position?.market.params.collateralToken !== zeroAddress && <TabsTrigger value="borrow" className="text-xs">Borrow</TabsTrigger>}
          </TabsList>
        </Tabs>
      </CardHeader>
      <CardContent className="space-y-3 px-3 py-3">
        <ToggleGroup
          type="single"
          variant="outline"
          size="sm"
          className="w-full"
          value={action}
          onValueChange={(v) => {
            if (!v) return
            setAction(v as MarketAction)
            setValue('')
            setIsMax(false)
            flow.reset()
          }}
        >
          {modeActions[mode].map((item) => (
            <ToggleGroupItem key={item} value={item} className="h-7 flex-1 px-1 text-[11px]">
              {shortLabels[item] ?? marketActionLabels[item]}
            </ToggleGroupItem>
          ))}
        </ToggleGroup>

        <AmountInput
          label={marketActionLabels[action]}
          value={displayed}
          onChange={(next, fromMax) => {
            setValue(next)
            setIsMax(fromMax && (action !== 'repay' || max === position?.borrowAssets))
          }}
          token={token}
          balance={user ? balance : undefined}
          balanceLabel={balanceLabel}
          max={user ? max : undefined}
          price={usesCollateral ? detail.collateralPrice : detail.loanPrice}
          disabled={flow.running}
          error={value && amount == null ? 'Invalid amount' : plan?.error}
        />

        <Preview rows={positionRows(detail, position, plan?.next)} />
        {loan && plan?.steps[0]?.kind === 'repayAll' && <>
          <p className="break-all text-xs">Max repayment budget: {formatUnits(plan.steps[0].amount, loan.decimals)} {loan.symbol}</p>
          <MaxRepaymentNotice byShares />
        </>}
        {plan?.next && (mode === 'borrow') && plan.next.borrowShares > 0n && (
          <div className="flex items-center justify-between rounded-md bg-muted/40 px-2.5 py-1.5 text-xs">
            <span className="text-muted-foreground">Liquidation price</span>
            <span className="num">{formatPrice(oraclePrice(plan.next.liquidationPrice, loan?.decimals, collateral?.decimals))} {loan?.symbol}/{collateral?.symbol}</span>
          </div>
        )}

        <RevokeAllowance chainId={chainId} flow={flow} token={detail.loanToken} spender={morpho}
          decimals={loan?.decimals} label={`${loan?.symbol ?? 'Loan'} → Morpho`} />
        <RevokeAllowance chainId={chainId} flow={flow} token={detail.collateralToken} spender={morpho}
          decimals={collateral?.decimals} label={`${collateral?.symbol ?? 'Collateral'} → Morpho`} />
        <HealthConfirmation risk={risk} disabled={flow.running} />
        <TxSteps steps={flow.steps} chainId={chainId} />

        {user ? (
          <Button className="h-9 w-full" disabled={!ready} onClick={submit}>
            {flow.running ? 'Confirm in wallet…' : marketActionLabels[action]}
          </Button>
        ) : <div className="[&>button]:h-9 [&>button]:w-full"><WalletButton /></div>}

        {mode === 'borrow' && chainCapabilities(chainId).leverage && (
          <Button asChild variant="ghost" size="sm" className="w-full text-xs text-muted-foreground">
            <Link to={`/leverage?chain=${chainId}&market=${position?.market.id ?? ''}`}>
              <ChartNoAxesCombined /> Open in leverage workbench
            </Link>
          </Button>
        )}
        <p className="text-[11px] leading-relaxed text-muted-foreground">
          Direct calls to Morpho Blue. Every call is simulated before signing.
          {position && position.market.params.collateralToken !== zeroAddress && <> Current health: <HealthFactor value={position.borrowShares === 0n ? undefined : position.healthFactor} className="text-[11px]" /></>}
        </p>
      </CardContent>
    </Card>
  )
}

export const formatPrice = (value: number | null) => (value == null ? '—' : format.number.digits(value >= 100 ? 2 : 6).of(value))
