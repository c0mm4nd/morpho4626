import { formatUnits } from 'viem'
import type { EulerPlan } from '@/lib/leverage/euler/route'
import type { PreviewRow } from '../tx/Preview'

const weth = (v: bigint) => formatUnits(v, 18) + ' WETH'
const usdc = (v: bigint) => formatUnits(v, 6) + ' USDC'

export function eulerPreview(plan?: EulerPlan) {
  const positions: PreviewRow[] = [], rows: PreviewRow[] = []
  if (!plan) return { positions, rows }
  const { before, worst, inputs, quote, direction } = plan
  const open = direction === 'open', exit = direction === 'exit'
  const risk = (p: typeof before) => p.debt ? Number(formatUnits(p.health, 18)).toFixed(5) : '∞'
  const ltv = (p: typeof before) => Number(formatUnits(p.ltv, 16)).toFixed(5) + '%'
  positions.push(
    { label: 'Collateral (WETH)', before: formatUnits(before.collateral, 18), after: formatUnits(worst.collateral, 18), changed: true },
    { label: 'Debt cap', before: usdc(before.debt), after: usdc(worst.debt), changed: true },
    { label: 'Worst HF', before: risk(before), after: risk(worst), changed: true },
    { label: 'Worst LTV', before: ltv(before), after: ltv(worst), changed: true },
  )
  if (open) rows.push({ label: 'Wallet input', before: weth(inputs.seed) })
  rows.push(
    { label: open ? 'Borrow & sell' : 'Sell', before: (open ? usdc : weth)(inputs.sell) },
    { label: 'Fixed output · 0 bps slippage', before: (open ? weth : usdc)(quote.output) },
    { label: 'Pool fee (included)', before: '0.30%' },
    { label: 'Cost vs oracle', before: `${plan.impactBps} bps` },
  )
  if (open) rows.push({ label: 'Vault shares', before: formatUnits(plan.legs[1].sharesReceived! + plan.legs[2].sharesReceived!, 18) })
  if (!open) rows.push({ label: 'Repay up to', before: usdc(inputs.repayCap) },
    { label: 'Estimated refund', before: usdc(plan.refund) })
  if (exit) rows.push({ label: 'All-in cost cap', before: usdc(plan.budget) },
    { label: 'Estimated return', before: weth(plan.collateralOut) })
  rows.push({ label: 'Deadline', before: new Date(Number(quote.deadline) * 1000).toLocaleTimeString() })
  return { positions, rows }
}
