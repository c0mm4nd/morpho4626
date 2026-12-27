import { useState, type ReactNode } from 'react'
import { erc20Abi, formatUnits, zeroAddress } from 'viem'
import { usePublicClient, useReadContracts } from 'wagmi'
import { WalletButton } from '@/components/layout/WalletButton'
import { AmountInput, parseAmount } from '@/components/tx/AmountInput'
import { Preview } from '@/components/tx/Preview'
import { RevokeAllowance } from '@/components/tx/RevokeAllowance'
import { TxSteps } from '@/components/tx/TxSteps'
import { Button } from '@/components/ui/button'
import { Card, CardContent, CardHeader } from '@/components/ui/card'
import { Tabs, TabsList, TabsTrigger } from '@/components/ui/tabs'
import { fmt } from '@/lib/format'
import { guardedSteps, useLiveQuote } from '@/lib/tx/guarded'
import { vaultBundler } from '@/lib/vault/shareProtection'
import { readEarn, quoteEarn } from '@/lib/vault/earnActions'
import { otherBundlerAdapters } from '@/lib/tx/spender'
import { useTxFlow } from '@/lib/tx/useTxFlow'
import type { useVaultDetail } from '@/lib/vault/useVaultDetail'
import type { VaultAction } from '@/lib/vault/vaultActions'

type Detail = Pick<ReturnType<typeof useVaultDetail>, 'user' | 'vault' | 'asset' | 'assetToken'> &
  Partial<Pick<ReturnType<typeof useVaultDetail>, 'assetPrice' | 'version' | 'liquidity'>> &
  { apy?: { one_day?: number | null } }

export function VaultActionPanel({ detail, chainId, verified, kind, subId = 0, accountPicker }: {
  detail: Detail; chainId: number; verified: boolean; kind?: string; subId?: number; accountPicker?: (running: boolean) => ReactNode
}) {
  const [action, setAction] = useState<VaultAction>('deposit')
  const [value, setValue] = useState('')
  const [requested, setRequested] = useState<bigint>()
  const [isMax, setIsMax] = useState(false)
  const flow = useTxFlow(chainId)
  const { user, assetToken, asset } = detail
  const amount = parseAmount(value, assetToken?.decimals)

  const client = usePublicClient({ chainId })
  const target = user && asset && assetToken && {
    chainId, user, asset, decimals: assetToken.decimals, vault: detail.vault, subId,
    kind: kind ?? (detail.version === 'v2' ? 'Morpho V2' : 'Morpho V1'),
  }
  const load = async () => {
    const data = await readEarn(client!, target!)
    if (data.kind === 'Morpho V2' && detail.liquidity != null && detail.liquidity < data.maxWithdraw) {
      data.maxWithdraw = detail.liquidity
    }
    return data
  }
  const live = useLiveQuote(['earn-action', target, detail.liquidity?.toString()], !!target, load)
  const state = live.data
  const input = { action, amount: amount ?? 0n, isMax, requested, symbol: assetToken?.symbol ?? undefined }
  const quote = useLiveQuote(['earn-quote', target, state?.blockNumber.toString(), state?.maxWithdraw.toString(), action, value, isMax, requested?.toString()],
    !!state && !!amount, () => quoteEarn(client!, state!, input))
  const plan = quote.data
  const conversion = plan?.conversion
  const blocked = !assetToken || !asset ? 'Asset data unavailable.' : live.blocked ?? quote.blocked
  const adapter = kind?.startsWith('Euler') ? undefined : vaultBundler(chainId)?.generalAdapter1
  // Batch discovery of less common grants on direct vault pages. GA1
  // recovery stays independent of multicall and the vault preview.
  const otherGrants = !kind && user && asset && asset !== zeroAddress
    ? otherBundlerAdapters(chainId).flatMap(({ name, address }) => [asset, detail.vault].map(token => ({
      token, spender: address, label: `${token === detail.vault ? 'Shares' : assetToken?.symbol ?? 'Asset'} → ${name}`,
    }))) : []
  const allowances = useReadContracts({
    contracts: otherGrants.map(({ token, spender }) => ({
      chainId, address: token, abi: erc20Abi, functionName: 'allowance', args: [user!, spender],
    } as const)),
    query: { enabled: !!otherGrants.length, refetchInterval: 15_000, retry: 1 },
  })
  const depositLimit = state && (state.maxDeposit < state.assetBalance ? state.maxDeposit : state.assetBalance)
  const current = state?.userAssets
  const next = conversion?.nextAssets
  const exactAsset = (v: bigint) => `${formatUnits(v, assetToken!.decimals)} ${assetToken?.symbol ?? ''}`
  const exactShares = (v: bigint) => formatUnits(v, state!.shareDecimals)
  const apy = detail.apy?.one_day
  const fmtAsset = (v: bigint | undefined) => v == null ? '—' : exactAsset(v)
  const yearly = (v: bigint | undefined) => (v == null || apy == null || !assetToken
    ? '—'
    : `${fmt.exact(BigInt(Math.floor(Number(v) * apy)), assetToken.decimals, 4)} ${assetToken.symbol ?? ''}`)

  const submit = async () => {
    if (!plan?.steps.length) return
    const steps = guardedSteps(plan, async () => quoteEarn(client!, await load(), input, plan))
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
            <TabsTrigger disabled={flow.running} value="deposit" className="text-xs">Deposit</TabsTrigger>
            <TabsTrigger disabled={flow.running} value="withdraw" className="text-xs">Withdraw</TabsTrigger>
          </TabsList>
        </Tabs>
      </CardHeader>
      <CardContent className="space-y-3 px-3 py-3">
        {accountPicker?.(flow.running)}
        <AmountInput
          label={action === 'deposit' ? 'Deposit' : 'Withdraw'}
          value={value}
          onChange={(v, fromMax) => { setValue(v); setRequested(fromMax && action === 'withdraw' ? current : undefined); setIsMax(fromMax && action === 'withdraw' && state?.maxWithdraw === state?.userAssets) }}
          token={assetToken}
          balance={user ? (action === 'deposit' ? state?.assetBalance : current) : undefined}
          balanceLabel={action === 'deposit' ? 'Wallet' : 'Deposited'}
          max={user ? (action === 'deposit' ? depositLimit : state?.maxWithdraw) : undefined}
          price={detail.assetPrice}
          disabled={flow.running}
          error={value && amount == null ? 'Invalid amount' : plan?.error}
        />
        <Preview className="[&_dd]:min-w-0 [&_dd]:break-all" rows={[
          { label: 'Your deposit', before: fmtAsset(current) },
          { label: 'Projected yearly earnings', before: yearly(current), after: next != null ? yearly(next) : undefined, changed: next != null && next !== current },
          ...(conversion ? [
            { label: action === 'deposit' ? 'Shares minted' : 'Shares burned', before: exactShares(conversion.shares) },
            { label: 'Redeemable value of shares', before: exactAsset(conversion.redeemable) },
            { label: 'Deposit after action', before: exactAsset(conversion.nextAssets) },
            ...(action === 'withdraw' ? [{ label: 'Wallet receives', before: exactAsset(conversion.assets) }] : []),
          ] : []),
          { label: kind ? 'APY' : 'APY (24h)', before: fmt.pct(apy) },
          ...(action === 'withdraw' ? [{ label: 'Withdrawable now', before: fmtAsset(state?.maxWithdraw) }] : []),
        ]} />
        {conversion?.rounding === 'warn' && <p className="text-xs text-destructive">Rounding loss is at least 0.1%. Consider a larger amount.</p>}
        {plan?.limits?.minimumShares != null && <p className="break-all text-xs">Minimum shares on-chain · {exactShares(plan.limits.minimumShares)}</p>}
        {action === 'withdraw' && requested != null && amount != null && requested > amount && <p className="text-xs">Max limited to {exactAsset(amount)} of {exactAsset(requested)}.</p>}
        {isMax && <p className="text-xs">Max redeems all shares. Proceeds change with interest.</p>}
        {blocked && <p className="break-words text-xs text-muted-foreground">{blocked} <button className="underline" onClick={() => live.blocked ? live.retry() : quote.retry()}>Refresh</button></p>}
        {state?.evc && <p className="text-xs text-muted-foreground">Euler EVC batch. The wallet funds deposits and receives withdrawals.</p>}
        <p className="text-xs text-muted-foreground">{adapter
          ? 'Bundler3 · GeneralAdapter1 enforces a 1 bp share price limit on-chain.'
          : 'No on-chain slippage protection. The quote is checked before signing.'}</p>
        {plan?.limits && action === 'withdraw' && <p className="text-xs text-muted-foreground">
          Approve and transfer {exactShares(plan.limits.transfer)} shares to GeneralAdapter1. Unused shares return in the same transaction. Any historical adapter balance is reported separately.
        </p>}
        <TxSteps steps={flow.steps} chainId={chainId} />
        {user ? (
          <Button className="h-9 w-full" disabled={!plan?.steps.length || !!blocked || flow.running} onClick={submit}>
            {flow.running ? 'Confirm in wallet…' : action === 'deposit' ? 'Deposit' : 'Withdraw'}
          </Button>
        ) : <div className="[&>button]:h-9 [&>button]:w-full"><WalletButton /></div>}
        {verified ? (
          <RevokeAllowance chainId={chainId} flow={flow} token={asset} spender={detail.vault}
            decimals={assetToken?.decimals} label={`${assetToken?.symbol ?? 'Asset'} → vault`} />
        ) : <p className="text-xs text-muted-foreground">Custom vault · Protocol membership unverified. Cannot revoke allowances to the vault itself.</p>}
        {adapter && asset && asset !== zeroAddress && <>
          <RevokeAllowance chainId={chainId} flow={flow} token={asset} spender={adapter}
            decimals={assetToken?.decimals} label={`${assetToken?.symbol ?? 'Asset'} → GeneralAdapter1`} />
          <RevokeAllowance chainId={chainId} flow={flow} token={detail.vault} spender={adapter}
            decimals={state?.shareDecimals} label="Shares → GeneralAdapter1" />
        </>}
        {otherGrants.map((grant, i) => (allowances.data?.[i]?.result ?? 0n) > 0n && (
          <RevokeAllowance key={`${grant.token}-${grant.spender}`} chainId={chainId} flow={flow} {...grant}
            decimals={grant.token === detail.vault ? state?.shareDecimals : assetToken?.decimals} />
        ))}
        <p className="text-[11px] leading-relaxed text-muted-foreground">
          Exact approvals. Every call is simulated before signing. Redeemable values are quotes subject to liquidity limits.
        </p>
      </CardContent>
    </Card>
  )
}
