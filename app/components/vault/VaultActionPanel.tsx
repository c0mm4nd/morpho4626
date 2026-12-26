import { useState, type ReactNode } from 'react'
import { WalletButton } from '@/components/layout/WalletButton'
import { AmountInput, parseAmount } from '@/components/tx/AmountInput'
import { Preview } from '@/components/tx/Preview'
import { TxSteps } from '@/components/tx/TxSteps'
import { Button } from '@/components/ui/button'
import { Card, CardContent, CardHeader } from '@/components/ui/card'
import { Tabs, TabsList, TabsTrigger } from '@/components/ui/tabs'
import { fmt } from '@/lib/format'
import { guardedSteps, type ActionPlan } from '@/lib/tx/guarded'
import { planEarn, type EarnInput, type EarnState } from '@/lib/vault/earnActions'
import { useTxFlow } from '@/lib/tx/useTxFlow'
import type { useVaultDetail } from '@/lib/vault/useVaultDetail'
import { planVaultAction, type VaultAction } from '@/lib/vault/vaultActions'

type Detail = Pick<ReturnType<typeof useVaultDetail>, 'user' | 'vault' | 'asset' | 'assetToken'> &
  Partial<Pick<ReturnType<typeof useVaultDetail>, 'assetPrice' | 'assetBalance' | 'userAssets' | 'shares' | 'maxWithdraw'>> &
  { apy?: { one_day?: number | null } }
type Live = {
  data?: EarnState
  blocked?: string
  retry: () => void
  rebuild: (input: EarnInput) => Promise<ActionPlan>
  accountPicker?: (running: boolean) => ReactNode
}

export function VaultActionPanel({ detail, chainId, live }: { detail: Detail; chainId: number; live?: Live }) {
  const [action, setAction] = useState<VaultAction>('deposit')
  const [value, setValue] = useState('')
  const [isMax, setIsMax] = useState(false)
  const flow = useTxFlow(chainId)
  const { user, assetToken } = detail
  const amount = parseAmount(value, assetToken?.decimals)

  const input = { action, amount: amount ?? 0n, isMax }
  const plan = live ? live.data && planEarn(live.data, input) : user && detail.asset
    ? planVaultAction({
      action, vault: detail.vault, asset: detail.asset, user, amount: amount ?? 0n, isMax,
      assetBalance: detail.assetBalance, userAssets: detail.userAssets, shares: detail.shares, maxWithdraw: detail.maxWithdraw,
    })
    : undefined

  // Unknown until the share balance and its conversion have loaded (never shown as a zero deposit).
  const depositLimit = live?.data && live.data.maxDeposit < live.data.assetBalance ? live.data.maxDeposit : detail.assetBalance
  const current = user ? detail.userAssets : undefined
  const next = current == null || amount == null || plan?.error ? undefined : action === 'deposit' ? current + amount : current - amount
  const apy = detail.apy?.one_day
  const fmtAsset = (v: bigint | undefined) => `${fmt.exact(v, assetToken?.decimals, 4)} ${assetToken?.symbol ?? ''}`
  const yearly = (v: bigint | undefined) => (v == null || apy == null || !assetToken
    ? '—'
    : `${fmt.exact(BigInt(Math.floor(Number(v) * apy)), assetToken.decimals, 4)} ${assetToken.symbol ?? ''}`)

  const submit = async () => {
    if (!plan?.steps.length) return
    const steps = live ? guardedSteps(plan, () => live.rebuild(input)) : plan.steps
    if (await flow.run(steps, { successMessage: `${action === 'deposit' ? 'Deposit' : 'Withdrawal'} complete` })) {
      setValue('')
      setIsMax(false)
    }
  }

  return (
    <Card className="gap-0 py-0">
      <CardHeader className="border-b px-3 py-2.5 [.border-b]:pb-2.5">
        <Tabs value={action} onValueChange={(v) => { setAction(v as VaultAction); setValue(''); setIsMax(false); flow.reset() }}>
          <TabsList className="h-8 w-full">
            <TabsTrigger disabled={!!live && flow.running} value="deposit" className="text-xs">Deposit</TabsTrigger>
            <TabsTrigger disabled={!!live && flow.running} value="withdraw" className="text-xs">Withdraw</TabsTrigger>
          </TabsList>
        </Tabs>
      </CardHeader>
      <CardContent className="space-y-3 px-3 py-3">
        {live?.accountPicker?.(flow.running)}
        <AmountInput
          label={action === 'deposit' ? 'Deposit' : 'Withdraw'}
          value={value}
          onChange={(v, fromMax) => { setValue(v); setIsMax(fromMax) }}
          token={assetToken}
          balance={user ? (action === 'deposit' ? detail.assetBalance : detail.userAssets) : undefined}
          balanceLabel={action === 'deposit' ? 'Wallet' : 'Deposited'}
          max={user ? (action === 'deposit' ? depositLimit : detail.maxWithdraw) : undefined}
          price={detail.assetPrice}
          disabled={flow.running}
          error={value && amount == null ? 'Invalid amount' : plan?.error}
        />
        <Preview rows={[
          { label: 'Your deposit', before: fmtAsset(current), after: next != null ? fmtAsset(next) : undefined, changed: next != null && next !== current },
          { label: 'Projected yearly earnings', before: yearly(current), after: next != null ? yearly(next) : undefined, changed: next != null && next !== current },
          { label: live ? 'APY' : 'APY (24h)', before: fmt.pct(apy) },
          ...(action === 'withdraw' ? [{ label: 'Withdrawable now', before: fmtAsset(detail.maxWithdraw) }] : []),
        ]} />
        {live?.blocked && <p className="break-words text-xs text-muted-foreground">{live.blocked} <button className="underline" onClick={live.retry}>Refresh</button></p>}
        {live?.data && live.data.evc && <p className="text-xs text-muted-foreground">Euler EVC batch. The wallet funds deposits and receives withdrawals.</p>}
        <TxSteps steps={flow.steps} chainId={chainId} />
        {user ? (
          <Button className="h-9 w-full" disabled={!plan?.steps.length || !!live?.blocked || flow.running} onClick={submit}>
            {flow.running ? 'Confirm in wallet…' : action === 'deposit' ? 'Deposit' : 'Withdraw'}
          </Button>
        ) : <div className="[&>button]:h-9 [&>button]:w-full"><WalletButton /></div>}
        {live?.data && live.data.allowance > 0n && !flow.running &&
          <Button className="w-full" variant="outline" size="sm" disabled={!!live.blocked} onClick={() => flow.run([{
            kind: 'approve', exact: true, amount: 0n, spender: detail.vault, token: detail.asset!, label: 'Revoke vault allowance',
          }])}>Revoke allowance ({fmtAsset(live.data.allowance)})</Button>}
        <p className="text-[11px] leading-relaxed text-muted-foreground">
          Standard ERC-4626 {action === 'deposit' ? 'deposit' : 'withdraw / redeem'} on the vault contract. Approvals use exact amounts and every call is simulated first.
        </p>
      </CardContent>
    </Card>
  )
}
