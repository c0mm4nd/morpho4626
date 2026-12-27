import { useState } from 'react'
import { erc4626Abi, formatUnits, getAddress, type Address } from 'viem'
import { useAccount, usePublicClient, useReadContract } from 'wagmi'
import { WalletButton } from '@/components/layout/WalletButton'
import { AmountInput, parseAmount } from '@/components/tx/AmountInput'
import { HealthConfirmation, useHealthConfirmation } from '@/components/tx/HealthConfirmation'
import { MaxRepaymentNotice } from '@/components/tx/MaxRepaymentNotice'
import { Preview } from '@/components/tx/Preview'
import { MarketAllowanceRecovery } from '@/components/tx/AllowanceRecovery'
import { RevokeAllowance } from '@/components/tx/RevokeAllowance'
import { TxSteps } from '@/components/tx/TxSteps'
import { Button } from '@/components/ui/button'
import { Card, CardContent } from '@/components/ui/card'
import { marketActionLabels, type MarketAction } from '@/lib/blue/marketActions'
import { fmt } from '@/lib/format'
import type { MarketState } from '@/lib/lending/common'
import { eulerChoices, readEuler } from '@/lib/lending/euler'
import { fluidNfts, readFluid } from '@/lib/lending/fluid'
import { readLista } from '@/lib/lending/lista'
import { min } from '@/lib/pool/math'
import { MOOLAH } from '@/lib/protocols/lista'
import type { LendingRow } from '@/lib/protocols/types'
import { guardedSteps, useLiveQuote } from '@/lib/tx/guarded'
import { useTxFlow } from '@/lib/tx/useTxFlow'
import { subAccount } from '@/lib/vault/earnActions'
import { asMeta } from './ProtocolBadge'

export function readOnlyReason(row: LendingRow) {
  if (row.lista?.terms) return 'Fixed-term market. Use the official Lista broker flow.'
  if (row.fluid && row.fluid.type !== '1') return 'T2–T4 smart vaults require DEX share accounting.'
  if (row.fluid && [row.loan, row.collateral].some(t => /^0xe{40}$/i.test(t?.address ?? ''))) {
    return 'Native value and refund handling is unavailable. Choose a T1 pair with two ERC-20 assets.'
  }
}

export function LendingActionPanel({ row }: { row: LendingRow }) {
  const { address } = useAccount()
  const reason = readOnlyReason(row)
  if (reason) return <div><p className="text-sm">Read-only · {reason}</p><MarketAllowanceRecovery row={row} /></div>
  if (!address) return <WalletButton />
  return <Form key={address} row={row} user={address} />
}

const actions: MarketAction[] = ['supplyCollateral', 'borrow', 'repay', 'withdrawCollateral', 'supply', 'withdraw']
const field = 'w-full rounded-md border bg-background p-2 text-xs'

function Form({ row, user }: { row: LendingRow; user: Address }) {
  const { chainId, protocol } = row
  const client = usePublicClient({ chainId })!
  const flow = useTxFlow(chainId)
  const [id, setId] = useState(1)
  const [nft, setNft] = useState('0')
  const [col, setCol] = useState<Address>()
  const [action, setAction] = useState<MarketAction>('supplyCollateral')
  const [value, setValue] = useState('')
  const [full, setFull] = useState(false)
  const euler = protocol === 'euler', fluid = protocol === 'fluid'
  const vault = row.key.split(':')[2]!
  // Revocation is independent of the health, price, lockdown and position reads.
  const spender = row.lista ? MOOLAH[chainId]!.moolah : getAddress(vault)
  const colAsset = useReadContract({ chainId, address: col, abi: erc4626Abi, functionName: 'asset', query: { enabled: euler && !!col } })
  const choices = useLiveQuote(['evk-collaterals', row.key], euler, () => eulerChoices(client, getAddress(vault)))
  const nfts = useLiveQuote(['fluid-nfts', row.key, user], fluid, () => fluidNfts(client, chainId, user, getAddress(vault)))
  const target = [row.key, user, id, nft, col, row.loan?.address, row.collateral?.address, row.lista?.terms != null]
  const load = (): Promise<MarketState> => euler ? readEuler(client, row, user, id, col!) :
    fluid ? readFluid(client, row, user, BigInt(nft)) : readLista(client, row, user)
  const live = useLiveQuote(['lending', ...target], !euler || !!col, load)
  const state = live.data
  const token = action === 'supplyCollateral' || action === 'withdrawCollateral' ? state?.collateral : state?.loan
  const amount = parseAmount(value, token?.decimals)
  const input = { action, amount: amount ?? 0n, full }
  const quote = useLiveQuote(['lending-preview', ...target, action, value, full, state?.blockNumber.toString()],
    !!amount && !!state, () => state!.quote(input))
  const plan = amount ? quote.data : undefined
  const blocked = live.blocked ?? quote.blocked
  const limit = state && (state.max[action] ?? (action === 'repay' ? min(state.debt, state.loan.balance) : token?.balance))
  const risk = useHealthConfirmation(plan?.health, [...target, action, value, full])
  const ready = !!plan?.steps.length && !flow.running && !blocked && risk.ready
  const reset = () => { setValue(''); setFull(false) }
  const change = () => { reset(); flow.reset() }
  const submit = async () => {
    if (!ready || !plan) return
    const steps = guardedSteps(plan, async () => (await load()).quote(input, plan), risk.accepted)
    if (await flow.run(steps)) {
      reset()
      if (fluid && nft === '0') {
        const result = await nfts.retry()
        const minted = result.data?.filter(i => !nfts.data?.includes(i))
        if (minted?.length === 1) setNft(String(minted[0]))
      }
    }
  }
  const units = (amount?: bigint, collateral = false) => {
    const t = collateral ? state?.collateral : state?.loan
    return t && amount != null ? formatUnits(amount, t.decimals) + ' ' + t.symbol : '—'
  }
  return <Card className="py-0"><CardContent className="space-y-3 p-3">
    {euler && <>
      <label className="block text-xs">EVC sub-account
        <select className={field} disabled={flow.running} value={id} onChange={e => { change(); setId(Number(e.target.value)) }}>
          {Array.from({ length: 256 }, (_, i) => <option key={i} value={i}>{i || 'Main'} · {subAccount(user, i)}</option>)}
        </select>
      </label>
      <p className="text-xs text-muted-foreground">Choose an unused number to start a new account. No operator approvals.</p>
      <select aria-label="Collateral vault" className={field} disabled={flow.running} value={col ?? ''} onChange={e => { change(); setCol(e.target.value ? getAddress(e.target.value) : undefined) }}>
        <option value="">Select collateral vault</option>
        {choices.data?.map(c => <option key={c.address} value={c.address}>{c.label} · {c.address}</option>)}
      </select>
      {choices.blocked && <p className="text-xs">{choices.blocked}</p>}
    </>}
    {fluid && <label className="block text-xs">Position
      <select className={field} disabled={flow.running} value={nft} onChange={e => { change(); setNft(e.target.value) }}>
        <option value="0">New NFT</option>
        {nfts.data?.map(i => <option key={String(i)} value={String(i)}>NFT #{i.toString()}</option>)}
      </select>
      {nfts.blocked}
    </label>}
    <div className="grid grid-cols-2 gap-1">
      {actions.slice(0, row.lista ? 6 : 4).map(a => <Button key={a} size="sm" variant={a === action ? 'secondary' : 'outline'}
        disabled={flow.running} aria-pressed={a === action} onClick={() => { change(); setAction(a) }}>{marketActionLabels[a]}</Button>)}
    </div>
    <AmountInput value={value} token={asMeta(token, row.chainId)} disabled={flow.running || !token} label={marketActionLabels[action]}
      balance={token?.balance} balanceLabel="Wallet" max={limit} error={value && amount == null ? 'Invalid amount' : plan?.error}
      onChange={(v, max) => {
        setValue(v)
        setFull(max && !!state && !!limit && (action === 'repay' && limit === (state.max.repay ?? state.debt) ||
          action === 'withdraw' && limit === state.supplied || action === 'withdrawCollateral' && limit === state.deposited))
      }} />
    <Preview className="[&_dd]:break-all" rows={[
      { label: 'Collateral', before: units(state?.deposited, true), after: units(plan?.collateralAfter, true), changed: plan?.collateralAfter != null && plan.collateralAfter !== state?.deposited },
      ...(row.lista ? [{ label: 'Supplied', before: units(state?.supplied), after: units(plan?.suppliedAfter), changed: plan?.suppliedAfter != null && plan.suppliedAfter !== state?.supplied }] : []),
      { label: 'Debt', before: units(state?.debt), after: units(plan?.debtAfter), changed: plan?.debtAfter != null && plan.debtAfter !== state?.debt },
      { label: 'Health factor', before: fmt.hf(state?.health, 6), after: fmt.hf(plan?.health, 6), changed: plan?.health != null && plan.health !== state?.health },
      ...(fluid && plan?.borrow ? [{ label: `Borrow fee bound (${plan.borrow.feeBps} bps)`, before: units(plan.borrow.fees) }] : []),
      ...(state?.minimum ? [{ label: 'Minimum borrowing', before: units(state.minimum) }] : []),
      ...(plan?.redeemable != null ? [{ label: 'Redeemable after deposit', before: units(plan.redeemable, true) }] : []),
      ...(fluid && plan?.repayAll != null ? [{ label: 'Full repayment cost', before: units(plan.repayAll) }] : []),
      ...(plan?.budget ? [{ label: 'Max repayment budget', before: units(plan.budget) }] : []),
    ]} />
    <p className="text-xs text-muted-foreground">{state?.description} {plan?.note} Estimates are checked before signing. Interest and prices may change before execution.</p>
    {full && (action === 'repay' ? <MaxRepaymentNotice byShares={!!row.lista} />
      : <p className="text-xs">Max withdraws the entire balance. The amount can change with interest and rounding.</p>)}
    {!full && action === 'repay' && <p className="text-xs text-muted-foreground">Confirm the revoke for any unused allowance.</p>}
    {blocked && <p className="break-words text-xs text-destructive">{blocked} <button className="underline" onClick={() => live.blocked ? live.retry() : quote.retry()}>Refresh</button></p>}
    <HealthConfirmation risk={risk} disabled={flow.running} />
    <TxSteps steps={flow.steps} chainId={chainId} />
    <Button className="w-full" disabled={!ready} onClick={submit}>{flow.running ? 'Confirm in wallet…' : marketActionLabels[action]}</Button>
    <RevokeAllowance chainId={chainId} flow={flow} spender={spender}
      token={state?.loan.address ?? asMeta(row.loan, row.chainId)?.address} decimals={state?.loan.decimals ?? row.loan?.decimals}
      label={`${state?.loan.symbol ?? row.loan?.symbol ?? 'Loan'} → ${spender.slice(0, 10)}`} />
    <RevokeAllowance chainId={chainId} flow={flow} spender={euler ? col : spender} registry={euler ? 'euler' : undefined}
      token={state?.collateral.address ?? colAsset.data ?? asMeta(row.collateral, row.chainId)?.address}
      decimals={state?.collateral.decimals ?? row.collateral?.decimals}
      label={`${state?.collateral.symbol ?? row.collateral?.symbol ?? 'Collateral'} → ${(col ?? spender).slice(0, 10)}`} />
  </CardContent></Card>
}
