import { useMemo, useState } from 'react'
import { WalletButton } from '@/components/layout/WalletButton'
import { AmountInput, parseAmount } from '@/components/tx/AmountInput'
import { Preview } from '@/components/tx/Preview'
import { TxSteps } from '@/components/tx/TxSteps'
import { Button } from '@/components/ui/button'
import { Card, CardContent, CardHeader } from '@/components/ui/card'
import { Tabs, TabsList, TabsTrigger } from '@/components/ui/tabs'
import { fmt } from '@/lib/format'
import { useTxFlow } from '@/lib/tx/useTxFlow'
import type { useVaultDetail } from '@/lib/vault/useVaultDetail'
import { planVaultAction, type VaultAction } from '@/lib/vault/vaultActions'

type Detail = ReturnType<typeof useVaultDetail>

export function VaultActionPanel({ detail, chainId }: { detail: Detail; chainId: number }) {
  const [action, setAction] = useState<VaultAction>('deposit')
  const [value, setValue] = useState('')
  const [isMax, setIsMax] = useState(false)
  const flow = useTxFlow(chainId)
  const { user, assetToken } = detail
  const amount = parseAmount(value, assetToken?.decimals)

  const plan = useMemo(() => user && detail.asset
    ? planVaultAction({
      action, vault: detail.vault, asset: detail.asset, user, amount: amount ?? 0n, isMax,
      assetBalance: detail.assetBalance, userAssets: detail.userAssets, shares: detail.shares, maxWithdraw: detail.maxWithdraw,
    })
    : undefined, [action, user, detail, amount, isMax])

  // Unknown until the share balance and its conversion have loaded (never shown as a zero deposit).
  const current = user ? detail.userAssets : undefined
  const next = current == null || amount == null || plan?.error ? undefined : action === 'deposit' ? current + amount : current - amount
  const apy = detail.apy?.one_day
  const fmtAsset = (v: bigint | undefined) => `${fmt.exact(v, assetToken?.decimals, 4)} ${assetToken?.symbol ?? ''}`
  const yearly = (v: bigint | undefined) => (v == null || apy == null || !assetToken
    ? '—'
    : `${fmt.exact(BigInt(Math.floor(Number(v) * apy)), assetToken.decimals, 4)} ${assetToken.symbol ?? ''}`)

  const submit = async () => {
    if (!plan?.steps.length) return
    if (await flow.run(plan.steps, { successMessage: `${action === 'deposit' ? 'Deposit' : 'Withdrawal'} complete` })) {
      setValue('')
      setIsMax(false)
    }
  }

  return (
    <Card className="gap-0 py-0">
      <CardHeader className="border-b px-3 py-2.5 [.border-b]:pb-2.5">
        <Tabs value={action} onValueChange={(v) => { setAction(v as VaultAction); setValue(''); setIsMax(false); flow.reset() }}>
          <TabsList className="h-8 w-full">
            <TabsTrigger value="deposit" className="text-xs">Deposit</TabsTrigger>
            <TabsTrigger value="withdraw" className="text-xs">Withdraw</TabsTrigger>
          </TabsList>
        </Tabs>
      </CardHeader>
      <CardContent className="space-y-3 px-3 py-3">
        <AmountInput
          label={action === 'deposit' ? 'Deposit' : 'Withdraw'}
          value={value}
          onChange={(v, fromMax) => { setValue(v); setIsMax(fromMax) }}
          token={assetToken}
          balance={user ? (action === 'deposit' ? detail.assetBalance : detail.userAssets) : undefined}
          balanceLabel={action === 'deposit' ? 'Wallet' : 'Deposited'}
          max={user ? (action === 'deposit' ? detail.assetBalance : detail.maxWithdraw) : undefined}
          price={detail.assetPrice}
          disabled={flow.running}
          error={value && amount == null ? 'Invalid amount' : plan?.error}
        />
        <Preview rows={[
          { label: 'Your deposit', before: fmtAsset(current), after: next != null ? fmtAsset(next) : undefined, changed: next != null && next !== current },
          { label: 'Projected yearly earnings', before: yearly(current), after: next != null ? yearly(next) : undefined, changed: next != null && next !== current },
          { label: 'APY (24h)', before: fmt.pct(apy) },
          ...(action === 'withdraw' ? [{ label: 'Withdrawable now', before: fmtAsset(detail.maxWithdraw) }] : []),
        ]} />
        <TxSteps steps={flow.steps} chainId={chainId} />
        {user ? (
          <Button className="h-9 w-full" disabled={!plan?.steps.length || flow.running} onClick={submit}>
            {flow.running ? 'Confirm in wallet…' : action === 'deposit' ? 'Deposit' : 'Withdraw'}
          </Button>
        ) : <div className="[&>button]:h-9 [&>button]:w-full"><WalletButton /></div>}
        <p className="text-[11px] leading-relaxed text-muted-foreground">
          Standard ERC-4626 {action === 'deposit' ? 'deposit' : 'withdraw / redeem'} on the vault contract. Approvals use exact amounts and every call is simulated first.
        </p>
      </CardContent>
    </Card>
  )
}
