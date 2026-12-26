import { useState } from 'react'
import { getAddress } from 'viem'
import { useAccount, usePublicClient } from 'wagmi'
import { WalletButton } from '@/components/layout/WalletButton'
import { AmountInput, parseAmount } from '@/components/tx/AmountInput'
import { Preview } from '@/components/tx/Preview'
import { RevokeAllowance } from '@/components/tx/RevokeAllowance'
import { TxSteps } from '@/components/tx/TxSteps'
import { Button } from '@/components/ui/button'
import { Card, CardContent } from '@/components/ui/card'
import { Tabs, TabsList, TabsTrigger } from '@/components/ui/tabs'
import { fmt } from '@/lib/format'
import { planPool, poolMax, type PoolAction } from '@/lib/pool/actions'
import { readPool, type PoolTarget } from '@/lib/pool/read'
import type { LendingRow } from '@/lib/protocols/types'
import { guardedSteps, useLiveQuote } from '@/lib/tx/guarded'
import { useTxFlow } from '@/lib/tx/useTxFlow'
import { asMeta } from './ProtocolBadge'

const labels = {
  supply: 'Supply', withdraw: 'Withdraw', borrow: 'Borrow', repay: 'Repay',
  enable: 'Enable collateral', disable: 'Disable collateral',
}

export function PoolActionPanel({ row }: { row: LendingRow }) {
  const { address: user } = useAccount()
  const { protocol, chainId, loan, pool } = row
  if (!loan || !pool || (protocol !== 'aave' && protocol !== 'spark')) return null
  if (!user) return <WalletButton />
  return <PoolForm key={user} row={row} target={{
    protocol, chainId, user, pool, asset: getAddress(loan.address), decimals: loan.decimals,
    aToken: row.aave && getAddress(row.aave.aToken.address),
  }} />
}

function PoolForm({ target, row }: { target: PoolTarget; row: LendingRow }) {
  const { chainId, decimals } = target
  const client = usePublicClient({ chainId })
  const query = useLiveQuote(['pool-action', target], true, () => readPool(client!, target))
  const state = query.data
  const r = state?.reserve
  const flow = useTxFlow(chainId)
  const [tab, setTab] = useState<'supply' | 'withdraw' | 'borrow' | 'repay' | 'collateral'>('supply')
  const [value, setValue] = useState('')
  const [full, setFull] = useState(false)
  const [accepted, setAccepted] = useState<bigint>()
  const toggle = tab === 'collateral'
  const action: PoolAction = toggle ? r?.collateral ? 'disable' : 'enable' : tab
  const amount = parseAmount(value, decimals)
  const input = { action, amount: amount ?? 0n, full, symbol: row.loan?.symbol ?? undefined }
  const plan = state && planPool(state, input)
  const max = state && poolMax(state, action)
  const next = plan?.next
  const ready = !!plan?.steps.length && !query.blocked && !flow.running &&
    (!plan.warning || (accepted != null && plan.health != null && plan.health >= accepted))
  const reset = () => { setValue(''); setFull(false); setAccepted(undefined) }
  const submit = async () => {
    if (!ready || !plan) return
    const steps = guardedSteps(plan, async () => planPool(await readPool(client!, target), input, plan.approvalLimit))
    if (await flow.run(steps, { successMessage: `${labels[action]} complete` })) reset()
  }
  const units = (n?: bigint) => fmt.exact(n, decimals, 6)
  const isolated = state && [...state.others, state.reserve].some(p => p.collateral && p.ceiling)
  return (
    <Card className="gap-0 py-0">
      <CardContent className="space-y-3 p-3">
        <Tabs value={tab} onValueChange={v => { reset(); flow.reset(); setTab(v as typeof tab) }}>
          <TabsList className="h-8 w-full">
            {(['supply', 'withdraw', 'borrow', 'repay', 'collateral'] as const).map(item =>
              <TabsTrigger key={item} value={item} disabled={flow.running} className="px-1 text-[11px]">
                {item === 'collateral' ? 'Collateral' : labels[item]}
              </TabsTrigger>)}
          </TabsList>
        </Tabs>
        {!toggle && <AmountInput label={labels[action]} value={value} token={asMeta(row.loan)} max={max}
          disabled={flow.running}
          onChange={(v, fromMax) => {
            setValue(v)
            const entered = fromMax ? max : parseAmount(v, decimals)
            setFull(fromMax && !!r && !!entered && ((action === 'withdraw' && entered === r.supplied) || (action === 'repay' && entered === r.debt)))
            setAccepted(undefined)
          }}
          balance={action === 'withdraw' ? r?.supplied : action === 'borrow' ? max : state?.wallet}
          balanceLabel={action === 'withdraw' ? 'Supplied' : action === 'borrow' ? 'Available' : 'Wallet'}
          error={value && amount == null ? 'Invalid amount' : plan?.error} />}
        {toggle && plan?.error && <p className="text-xs text-destructive">{plan.error}</p>}
        <Preview rows={[
          { label: 'Supplied', before: units(r?.supplied), after: units(next?.supplied), changed: !!next && next.supplied !== r?.supplied },
          { label: 'Variable debt', before: units(r?.debt), after: units(next?.debt), changed: !!next && next.debt !== r?.debt },
          { label: 'Used as collateral', before: !r ? '—' : r.collateral ? 'Yes' : 'No', after: next?.collateral ? 'Yes' : 'No', changed: !!next && next.collateral !== r?.collateral },
          { label: 'E-mode / Isolation', before: state ? `${state.mode || 'Off'} / ${isolated ? state.isolation === 'unknown' ? 'Check Pool' : 'On' : 'Off'}` : '—' },
          { label: 'Pool health factor', before: fmt.hf(state?.health, 6), after: fmt.hf(plan?.health, 6), changed: !!next && state?.health !== plan?.health, tone: plan?.warning || plan?.error ? 'text-destructive' : undefined },
        ]} />
        {plan?.notice && <p className="text-xs text-muted-foreground">{plan.notice}</p>}
        {full && <p className="text-xs">Max {action === 'repay' ? 'repays all variable debt' : 'withdraws the entire supply'}. The amount changes with interest.</p>}
        <p className="text-xs text-muted-foreground">Debt and health are estimates checked before signing. Interest and prices can change before execution.</p>
        {query.blocked && <p className="break-words text-xs text-muted-foreground">{query.blocked} <button className="underline" onClick={() => query.retry()}>Refresh</button></p>}
        {plan?.warning && <label className="flex items-start gap-2 rounded border border-destructive p-2 text-xs font-semibold text-destructive">
          <input type="checkbox" disabled={flow.running} checked={accepted != null && plan.health! >= accepted}
            onChange={e => setAccepted(e.target.checked ? plan.health : undefined)} />
          Health below 1.05. A small price change could trigger liquidation. I accept this risk.
        </label>}
        <TxSteps steps={flow.steps} chainId={chainId} />
        <Button className="h-9 w-full" disabled={!ready} onClick={submit}>
          {flow.running ? 'Confirm in wallet…' : labels[action]}
        </Button>
        <RevokeAllowance chainId={chainId} flow={flow} token={target.asset} spender={target.pool}
          decimals={decimals} label={`${row.loan?.symbol} → Pool`} />
        <p className="text-[11px] text-muted-foreground">
          {action === 'repay' ? 'Fixed repayments are capped by outstanding debt. Max repays all variable debt when funded. Approval includes up to 0.1% interest. Confirm the final revoke to clear any remainder.'
            : 'Direct Pool calls. Variable-rate borrowing only. Wrap native assets before supplying.'}
        </p>
      </CardContent>
    </Card>
  )
}
