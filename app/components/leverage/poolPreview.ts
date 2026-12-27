import { fmt } from '@/lib/format'
import type { FluidPlan } from '@/lib/leverage/fluid/route'
import type { PoolPlan } from '@/lib/leverage/pool/route'
import { formatUnits } from 'viem'
import type { PreviewRow } from '../tx/Preview'

export function poolPreview(plan?: PoolPlan | FluidPlan) {
  const positions: PreviewRow[] = [], rows: PreviewRow[] = []
  if (!plan) return { positions, rows }
  const { inputs, quote, before, worst, limits, direction } = plan
  const fluid = plan.protocol === 'fluid'
  const symbol = fluid ? 'wstETH' : 'WETH'
  const open = direction === 'open'
  const eth = (value: bigint) => formatUnits(value, 18) + ' ' + symbol
  const usd = (value: bigint) => formatUnits(value, 6) + ' USDC'
  const output = open ? eth : usd
  const hf = (n: bigint) => fmt.hf(n, 5, limits.minHealthAfter)
  const ltv = (n: bigint) => fmt.ltv(n, undefined, 5, limits.maxLtvAfter)
  positions.push(
    { label: 'Collateral', before: eth(before.collateral), after: eth(worst.collateral), changed: true },
    { label: 'Variable debt · upper bound', before: usd(before.debt), after: usd(worst.debt), changed: true },
    { label: 'Worst HF', before: hf(before.health), after: hf(worst.health), changed: true },
    { label: 'Worst LTV', before: ltv(before.ltv), after: ltv(worst.ltv), changed: true },
  )
  if (open && !fluid) rows.push({ label: 'Wallet input', before: eth(inputs.seed) })
  if (fluid) rows.push(
    { label: 'Fluid T1 #14', before: 'NFT #' + plan.nft },
    { label: 'Withdrawal gap', before: plan.gap / 100 + '%' },
    { label: 'Minimum borrowing', before: usd(plan.minimumBorrowing) },
    { label: 'Borrow fee · upper bound', before: plan.feeBps + ' bps · ' + usd(plan.fees.borrow) },
  )
  rows.push(
    { label: open ? 'Borrow & sell' : 'Sell', before: (open ? usd : eth)(inputs.sell) },
    { label: 'Swap quote', before: output(quote.output) },
    { label: open ? 'Minimum out · resupply' : 'Minimum out', before: output(quote.minimum) },
    { label: 'Slippage budget', before: `${quote.slippageBps} bps · 1 bp execution cap` },
    { label: 'Swap fee included', before: fluid ? '0.05% + 0.01%' : '0.05%' },
    { label: 'Net cost vs oracle', before: `${plan.costBps} bps` },
    { label: 'Largest rounding loss', before: `${plan.roundingBps} bps` },
    { label: 'Variable APR now', before: fluid ? formatUnits(plan.rate, 2) + '%' : fmt.pct(Number(formatUnits(plan.rate, 27)), 4) },
    { label: open ? 'HF after borrow' : 'HF after withdrawal', before: hf(plan.interimHealth) },
  )
  if (!open) rows.push({ label: fluid && direction === 'partial' ? 'Fixed repayment' : 'Repayment cap', before: usd(inputs.repayCap) }, { label: 'Estimated repayment', before: usd(plan.paid) })
  if (!plan.atomicRequired) rows.push({ label: 'Morpho flash loan · no fee', before: usd(inputs.repayCap) })
  if (direction === 'exit') rows.push({ label: 'Estimated ' + symbol + ' returned', before: eth(plan.returned) })
  rows.push({ label: 'Estimated swap change', before: output(quote.output - (open ? quote.minimum : plan.paid)) },
    { label: plan.atomicRequired ? 'Swap deadline' : 'Sign before', before: new Date(Number(quote.deadline) * 1000).toLocaleTimeString() })
  return { positions, rows }
}
