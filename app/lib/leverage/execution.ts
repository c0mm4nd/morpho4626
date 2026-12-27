import { onlineManager } from '@tanstack/react-query'
import { encodeFunctionData, type Address, type Hex, type TransactionReceipt } from 'viem'
import { WAD } from '../pool/math'
import { quoteLifetime } from '../tx/guarded'
import { healthAccepted } from '../tx/health'
import { checkOutcomes, debtLimit, lossBudget, minimumOut, type Outcomes } from '../tx/outcomes'
import type { ContractCall, TxStep } from '../tx/useTxFlow'
import type { DepositRiskConstraints } from './types'

export type Direction = 'open' | 'partial' | 'exit'
export type Permission = { kind: 'allowance' | 'delegation'; token: Address; spender: Address; amount: bigint }
export type RiskPosition = { collateral: bigint; debt: bigint; health: bigint; ltv: bigint }
export type ExecutionPlan = {
  chainId: number
  user: Address
  receiver: Address
  market: Address
  assets: readonly [Address, Address]
  direction: Direction
  permissions: Permission[]
  currentGrants: bigint[]
  inputs: { seed: bigint; principal: bigint; sell: bigint; repayCap: bigint }
  quote: { output: bigint; minimum: bigint; slippageBps: bigint; deadline: bigint }
  fees: { borrow: bigint; rate: bigint; flash: bigint; route: bigint }
  before: RiskPosition
  worst: RiskPosition
  limits: DepositRiskConstraints
  legs: Outcomes[]
  calls: ContractCall[]
  // An exit proof is constructed by the protocol encoder, never inferred from a receipt.
  exitProof?: 'verifyDebtMax' | 'repayMax' | 'fluidMax'
  budget: bigint
  funded: boolean
}

export type LeveragePlan = ExecutionPlan & (
  | { protocol: 'euler'; account: Address; prefix: Hex; shares: bigint; exact: bigint; index: bigint }
  | { protocol: 'aave' | 'spark'; poolSnapshot: Hex; atomicRequired: true }
  | { protocol: 'aave'; poolSnapshot: Hex; atomicRequired: false }
  | { protocol: 'fluid'; nft: bigint; rawPosition: bigint; atomicRequired: true }
)

export function checkRisk({ worst, limits, direction, exitProof, quote, before, inputs }: ExecutionPlan) {
  const { output, minimum, slippageBps } = quote
  const release = direction === 'exit' && exitProof === 'verifyDebtMax' && !before.debt && !inputs.sell && !output && !minimum
  if ((!release && output <= 0n) || minimum > output || slippageBps < 0n || slippageBps > 10000n ||
      minimum < minimumOut(output) || minimum < output - lossBudget(output, slippageBps)) {
    throw new Error('Minimum output violates the confirmed price or slippage limit.')
  }
  if (direction === 'exit' && (!exitProof || worst.debt || worst.collateral)) throw new Error('Full settlement is required on chain.')
  if (!worst.debt) return
  if (worst.health < WAD) throw new Error('Health factor below 1.0.')
  if ((limits.minHealthAfter != null && worst.health < limits.minHealthAfter) ||
      (limits.maxLtvAfter != null && worst.ltv > limits.maxLtvAfter)) throw new Error('Result violates your risk limits.')
}

export function requireCleared(balances: readonly bigint[], permissions: readonly bigint[], operators: readonly boolean[]) {
  if (balances.some(Boolean)) throw new Error('Unexpected transit balance. Check the accounts before continuing.')
  if (permissions.some(Boolean) || operators.some(Boolean)) throw new Error('Unexpected allowance or delegation. Review permissions.')
}

function fixed(p: LeveragePlan) {
  return JSON.stringify([p.protocol, p.chainId, p.user, p.receiver, p.market, p.assets, p.direction, p.inputs,
    p.permissions, p.quote, p.budget, p.limits, p.exitProof, p.calls.map(c => [c.address, c.value, encodeFunctionData(c)]),
    p.protocol === 'euler' ? [p.prefix, p.account, p.shares] : p.protocol === 'fluid' ? [p.nft, p.rawPosition] : [p.poolSnapshot, p.atomicRequired]],
  (_, v) => typeof v === 'bigint' ? String(v) : v)
}

export function checkRefresh(base: LeveragePlan, next: LeveragePlan) {
  if (base.user !== next.receiver || fixed(base) !== fixed(next) || !next.calls.length || next.legs.length !== base.legs.length) {
    throw new Error('Position, inputs or calls changed. Review a new preview.')
  }
  if (base.protocol === 'euler' && next.protocol === 'euler') {
    // EVK debtOfExact has 31 fractional bits. Compare the two rounding intervals
    // before converting to assets, so one additional USDC base unit cannot hide in interest.
    if (!base.index || next.index < base.index || next.exact * base.index >= (base.exact + 1n) * next.index ||
        (next.exact + 1n) * base.index <= base.exact * next.index || !!base.exact !== !!next.exact) {
      throw new Error('Debt principal changed. Review a new preview.')
    }
  }
  if (next.before.debt > debtLimit(base.before.debt) || (base.direction === 'exit' && next.before.debt > base.inputs.repayCap)) {
    throw new Error('Debt exceeds the confirmed budget.')
  }
  for (const k of Object.keys(base.fees) as (keyof ExecutionPlan['fees'])[]) {
    if (next.fees[k] > base.fees[k]) throw new Error('Fee increased. Review a new preview.')
  }
  checkRisk(next)
  checkOutcomes({ health: base.worst.health }, { health: next.worst.health })
  base.legs.forEach((leg, i) => checkOutcomes(leg, next.legs[i]))
}

export type Execution<P extends LeveragePlan> = {
  plan: P
  rebuild: (base: P) => Promise<P>
  verify: (receipt: TransactionReceipt) => Promise<string>
}

// One confirmed baseline survives resets, approvals and any intervening blocks.
// Only the single-call executor can emit ordinary transaction steps.
export function guardedExecution<P extends LeveragePlan & ({ protocol: 'euler' } | { atomicRequired: false })>(
  { plan, rebuild, verify }: Execution<P>, accepted?: bigint,
): TxStep[] {
  if (!healthAccepted(plan.worst.health, accepted)) return []
  const check = async (funded: boolean, grant?: { index: number; current: bigint }) => {
    const start = Date.now()
    if (!onlineManager.isOnline()) throw new Error('Offline. Reconnect and retry.')
    const fresh = await rebuild(plan)
    checkRefresh(plan, fresh)
    if (!healthAccepted(fresh.worst.health, accepted)) throw new Error('Review the new health factor and confirm again.')
    if (grant && fresh.currentGrants[grant.index] !== grant.current) throw new Error('Allowance changed. Review the new preview.')
    if (funded && !fresh.funded) throw new Error('Exact allowance and full simulation required.')
    if (!onlineManager.isOnline() || Date.now() - start > quoteLifetime || Date.now() >= Number(plan.quote.deadline) * 1000) {
      throw new Error('Quote expired. Refresh and retry.')
    }
  }
  if (plan.calls.length !== 1 || plan.permissions.some(p => p.kind !== 'allowance')) throw new Error('Unsupported execution mode.')
  return [{ kind: 'task', label: 'Refresh position, price and limits', run: async () => {
    await check(false)
    return [
      ...plan.permissions.map(({ token, spender, amount }, index): TxStep => ({
        kind: 'approve', token, spender, amount, label: plan.protocol === 'euler' ? 'Approve exact wallet input' : 'Approve exact aWETH to GeneralAdapter1', recoverReused: true,
        beforeSign: (current = 0n) => check(false, { index, current }),
      })),
      { kind: 'call', label: plan.protocol === 'euler' ? 'Execute EVC batch' : 'Execute Morpho flash repayment', call: plan.calls[0], beforeSign: () => check(true), verify },
    ]
  } }]
}
