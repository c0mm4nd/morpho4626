import { batchRepayment } from '../tx/atomic'
import { formatUnits, getAddress, isAddressEqual, maxInt128, minInt256, parseAbi, parseEventLogs, type Address, type PublicClient } from 'viem'
import { min } from '../pool/math'
import { fluidHealth } from '../protocols/fluid'
import { fluidResolverAbi as abi, oracleAbi, resolver, verifiedLiquidationRate } from '../protocols/positions/fluid'
import type { LendingRow } from '../protocols/types'
import { latestBlock } from '../tx/guarded'
import { filled } from '../tx/settlement'
import { borrowOutcome } from '../tx/outcomes'
import type { TxStep } from '../tx/useTxFlow'
import { approve, deny, readToken, repaymentBudget, risk, unleveraged, type Input, type MarketState, type Plan, type Token } from './common'
import { minimumMessage, readLiquidityMinimum } from './fluidLiquidity'
import { fluidFee, fullCost, projectFluid, unpackPosition, type RawPosition } from './fluidMath'

export const operate = parseAbi([
  'function fetchLatestPosition(int256,uint256,uint256,uint256) view returns (int256,uint256,uint256,uint256,uint256)',
  'function operate(uint256,int256,int256,address) payable returns (uint256,int256,int256)',
  'event LogOperate(address user,uint256 nftId,int256 col,int256 debt,address to)',
])

export type FluidState = RawPosition & {
  user: Address; owner: Address; nft: bigint; vault: Address; deposited: bigint; debt: bigint
  loan: Token; collateral: Token; price: bigint; operatePrice: bigint; lt: number; maxLimit: number; factor: number; fee: number
  collateralMinimum: bigint; loanMinimum: bigint
  minimum: bigint; withdrawable: bigint; borrowable: bigint
}

const t1Minimum = 10000n

// Check both thresholds before requesting a swap quote, which can itself fail for tiny inputs.
export function firstBorrowError({ debt, loan, minimum, loanMinimum }: FluidState, amount: bigint) {
  const operationMinimum = loanMinimum > t1Minimum ? loanMinimum : t1Minimum
  if (debt || (amount >= minimum && amount >= operationMinimum)) return
  const units = (value: bigint) => `${formatUnits(value, loan.decimals)} ${loan.symbol}`
  return `You entered ${units(amount)}. Fluid’s minimum borrowing amount is ${units(minimum)} and the minimum operation amount is ${units(operationMinimum)}. Increase the borrow amount.`
}

export function planFluid(s: FluidState, input: Input, confirmed?: Plan): Plan {
  const { action, full } = input
  const { user, owner, nft, debt, deposited, loan, collateral, vault } = s
  const deposit = action === 'supplyCollateral', withdraw = action === 'withdrawCollateral'
  const repay = action === 'repay', borrow = action === 'borrow'
  if (!isAddressEqual(owner, user)) return deny('Only the NFT owner can operate this position.')
  if (!nft && !deposit) return deny('Deposit collateral to create a position first.')
  if (!deposit && !withdraw && !repay && !borrow) return deny('Unsupported Fluid operation.')
  const all = full && (repay || withdraw)
  const cost = all && repay ? fullCost(s) : undefined
  const amount = cost ?? (all ? deposited : input.amount)
  if (amount <= 0n || amount > maxInt128) return deny('Amount outside signed range.')
  const token = deposit || withdraw ? collateral : loan
  const minimum = deposit || withdraw ? s.collateralMinimum : s.loanMinimum
  const borrowError = borrow && firstBorrowError(s, amount)
  if (borrowError) return deny(borrowError)
  if (amount < minimum) return deny(minimumMessage(minimum, token.decimals, token.symbol))
  if (!all && amount < t1Minimum) return deny('Below T1 minimum operation (10,000 base units).')
  if (borrow && amount > s.borrowable) return deny('Exceeds Fluid borrow limit or available cash.')
  // Resolver deducts the withdrawal gap from the Liquidity allowance, then caps at available cash.
  if (withdraw && amount > s.withdrawable) return deny('Exceeds Fluid withdrawal gap or cash limit.')
  if (withdraw && amount > deposited) return deny('Exceeds deposited collateral.')
  if (repay && !full && amount >= debt) return deny('Use Max to settle all accrued debt.')
  if (cost != null && cost > loan.balance) {
    return deny(`Insufficient wallet balance. Full repayment requires ${formatUnits(cost, loan.decimals)} ${loan.symbol} including Fluid rounding.`)
  }
  const budget = cost == null ? undefined : repaymentBudget(cost, loan.balance, confirmed)
  if (cost != null && budget != null && budget < cost) return deny('Full repayment exceeds the approved budget. Review the preview.')
  if ((deposit || repay) && amount > token.balance) return deny('Insufficient wallet balance.')
  if (withdraw && all && s.debtRaw) return deny('Repay the debt before withdrawing all collateral.')
  // Keep the resolver's minimum on the requested amount too. Rounding charges
  // must not qualify a smaller loan or a smaller remaining balance.
  const requestedDebt = debt + (borrow ? amount : repay ? -amount : 0n)
  const delta = all ? minInt256 : withdraw || repay ? -amount : amount
  const colDelta = deposit || withdraw ? delta : 0n
  const debtDelta = borrow || repay ? delta : 0n
  const { collateralAfter, debtAfter } = projectFluid(s, colDelta, debtDelta, s.fee)
  if (!all && (borrow || repay) && min(requestedDebt, debtAfter) < s.minimum) {
    const advice = borrow ? 'Increase the borrow amount.' : 'Repay less or settle the full debt.'
    return deny(`Debt would be below Fluid’s minimum borrowing amount of ${formatUnits(s.minimum, loan.decimals)} ${loan.symbol}. ${advice}`)
  }
  if (debtAfter && (borrow || withdraw)) {
    if (debtAfter * 10n ** 31n > collateralAfter * s.price * BigInt(s.maxLimit)) return deny('Exceeds liquidation max limit.')
    if (debtAfter * 10n ** 31n > collateralAfter * s.operatePrice * BigInt(s.factor)) return deny('Exceeds Fluid collateral factor.')
  }
  const health = debtAfter ? fluidHealth(collateralAfter, debtAfter, s.price, s.lt) : unleveraged
  const steps: TxStep[] = []
  if (deposit || repay) steps.push(approve(token, budget ?? amount))
  steps.push({ kind: 'call', label: 'Operate T1 vault',
    call: { address: vault, abi: operate, functionName: 'operate', args: [nft, colDelta, debtDelta, user] },
    settle: receipt => {
      const result = parseEventLogs({ abi: operate, logs: receipt.logs }).find(e => isAddressEqual(e.address, vault) &&
        isAddressEqual(e.args.user, user) && isAddressEqual(e.args.to, user) && (!nft || e.args.nftId === nft))
      if (!result) return
      const { col, debt, nftId } = result.args
      const change = deposit || withdraw ? col : debt
      return 'NFT #' + nftId + ' · ' + filled(deposit ? 'Deposited' : repay ? 'Repaid' : borrow ? 'Borrowed' : 'Withdrew',
        change < 0n ? -change : change, confirmed?.repayAll ?? cost ?? input.amount, token.decimals, token.symbol, repay && full, full)
    },
  })
  if (repay) steps.push(approve(loan, 0n))
  return risk({ steps: repay && full ? batchRepayment(steps) : steps, budget, health, debtAfter, collateralAfter, repayCollateral: s.collateralRaw, scaledPrincipal: s.debtRaw,
    borrow: borrow ? borrowOutcome(debt, amount, debtAfter, fluidFee(s, amount, s.fee), s.fee) : undefined,
    repayAll: cost, assetsReceived: withdraw || borrow ? amount : undefined })
}

export async function fluidNfts(client: PublicClient, chainId: number, user: Address, vault: Address) {
  const address = resolver[chainId]!
  const blockNumber = await latestBlock(client)
  const ids = await client.readContract({ address, abi, blockNumber, functionName: 'positionsNftIdOfUser', args: [user] })
  const vaults = await client.multicall({ blockNumber, allowFailure: false, contracts: ids.map(id =>
    ({ address, abi, functionName: 'vaultByNftId', args: [id] } as const)) })
  return ids.filter((_, i) => isAddressEqual(vaults[i]!, vault))
}

type FluidMarket = Pick<LendingRow, 'chainId' | 'loan' | 'collateral'> & {
  fluid?: Pick<NonNullable<LendingRow['fluid']>, 'type' | 'id' | 'address'>
}

export async function readFluidState(client: PublicClient, row: FluidMarket, user: Address, nft: bigint, blockNumber: bigint) {
  if (row.fluid?.type !== '1') throw new Error('Smart vaults T2–T4 are read-only.')
  const vault = getAddress(row.fluid.address)
  const base = { address: resolver[row.chainId]!, abi, blockNumber }
  const [data, position, registered, word] = await Promise.all([
    client.readContract({ ...base, functionName: 'getVaultEntireData', args: [vault] }),
    nft ? client.readContract({ ...base, functionName: 'positionByNftId', args: [nft] }) : undefined,
    client.readContract({ ...base, functionName: 'getVaultAddress', args: [BigInt(row.fluid.id)] }),
    nft ? client.readContract({ ...base, functionName: 'getPositionDataRaw', args: [vault, nft] }) : 1n,
  ])
  const { constantVariables: c, configs, limits } = data
  if (registered !== vault || data.vault !== vault || data.isSmartCol || data.isSmartDebt || c.vaultType !== 10000n) throw new Error('Unverified T1 vault.')
  const p = position?.[0]
  if (position && (position[1].vault !== vault || p?.nftId !== nft || !isAddressEqual(p.owner, user))) throw new Error('Select an NFT owned by this wallet in this vault.')
  const [loan, collateral, direct] = await Promise.all([
    readToken(client, blockNumber, user, c.borrowToken.token0, vault, row.loan),
    readToken(client, blockNumber, user, c.supplyToken.token0, vault, row.collateral),
    client.readContract({ address: configs.oracle, abi: oracleAbi, blockNumber, functionName: 'getExchangeRateLiquidate' }),
  ])
  const [collateralMinimum, loanMinimum] = await Promise.all([
    readLiquidityMinimum(client, blockNumber, c.liquidity, collateral.address, collateral.decimals),
    readLiquidityMinimum(client, blockNumber, c.liquidity, loan.address, loan.decimals),
  ])
  const price = verifiedLiquidationRate(configs.oraclePriceLiquidate, direct)
  if (!price || !configs.oraclePriceOperate || !configs.liquidationThreshold) throw new Error('Fluid liquidation or operate price unavailable.')
  const debt = p?.borrow ?? 0n, deposited = p?.supply ?? 0n
  const { minimumBorrowing: minimum, withdrawable, borrowable } = limits
  const lt = configs.liquidationThreshold
  const supplyIndex = data.pricesAndRates[6], borrowIndex = data.pricesAndRates[7]
  if (!word || !supplyIndex || !borrowIndex) throw new Error('Fluid position or exchange prices unavailable.')
  const { collateral: raw, gross, dust, tick, tickId } = unpackPosition(word)
  let collateralRaw = raw, debtRaw = gross - dust
  if (p?.isLiquidated) {
    // The resolver calls this with its own unrounded gross debt. Replay the
    // liquidation branch using operate's input before subtracting stored dust.
    const tickData = await client.readContract({ ...base, functionName: 'getTickDataRaw', args: [vault, tick] })
    const [, currentDebt, currentCol] = await client.readContract({ address: vault, abi: operate, blockNumber,
      functionName: 'fetchLatestPosition', args: [tick, tickId, gross, tickData] })
    debtRaw = currentDebt > dust ? currentDebt - dust : 0n
    collateralRaw = debtRaw ? currentCol : 0n
  }
  const rawPosition = { collateralRaw, debtRaw, supplyIndex, borrowIndex }
  const state: FluidState = { user, owner: p?.owner ?? user, vault, nft, deposited, debt, price, lt, loan, collateral,
    factor: configs.collateralFactor, operatePrice: configs.oraclePriceOperate, maxLimit: configs.liquidationMaxLimit,
    fee: configs.borrowFee, collateralMinimum, loanMinimum, withdrawable, borrowable, minimum, ...rawPosition }
  return { state, word, data, position: p }
}

export async function readFluid(client: PublicClient, row: LendingRow, user: Address, nft: bigint): Promise<MarketState> {
  const blockNumber = await latestBlock(client)
  const { state, data: { configs } } = await readFluidState(client, row, user, nft, blockNumber)
  const { loan, collateral, deposited, debt, minimum, price, lt, borrowable, withdrawable } = state
  return { blockNumber, loan, collateral, deposited, debt, minimum, health: fluidHealth(deposited, debt, price, lt) ?? unleveraged,
    max: { borrow: borrowable, repay: fullCost(state), withdrawCollateral: min(deposited, withdrawable) },
    description: `T1 · Withdrawal gap ${configs.withdrawalGap / 100}% · Liquidation max ${configs.liquidationMaxLimit / 100}%. Final amounts include protocol rounding.`,
    quote: async (input, confirmed) => planFluid(state, input, confirmed) }
}
