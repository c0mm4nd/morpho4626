import { getAddress, isAddressEqual, maxInt128, minInt256, parseAbi, parseEventLogs, type Address, type PublicClient } from 'viem'
import { min } from '../pool/math'
import { fluidHealth } from '../protocols/fluid'
import { fluidResolverAbi as abi, oracleAbi, resolver, verifiedLiquidationRate } from '../protocols/positions/fluid'
import type { LendingRow } from '../protocols/types'
import { latestBlock } from '../tx/guarded'
import { filled } from '../tx/settlement'
import type { TxStep } from '../tx/useTxFlow'
import { approve, deny, readToken, repaymentBudget, risk, unleveraged, type Input, type MarketState, type Plan, type Token } from './common'

const operate = parseAbi([
  'function operate(uint256,int256,int256,address) payable returns (uint256,int256,int256)',
  'event LogOperate(address user,uint256 nftId,int256 col,int256 debt,address to)',
])

type FluidState = {
  user: Address; owner: Address; nft: bigint; vault: Address; deposited: bigint; debt: bigint
  loan: Token; collateral: Token; price: bigint; operatePrice: bigint; lt: number; maxLimit: number; factor: number; fee: number
  minimum: bigint; withdrawable: bigint; borrowable: bigint; principal: bigint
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
  const amount = all ? repay ? debt : deposited : input.amount
  if (amount <= 0n || amount > maxInt128 || (!all && amount < 10000n)) return deny('Below minimum operation (10,000 base units) or outside signed range.')
  if (borrow && amount > s.borrowable) return deny('Exceeds Fluid borrow limit or available cash.')
  // Resolver deducts the withdrawal gap from the Liquidity allowance, then caps at available cash.
  if (withdraw && amount > s.withdrawable) return deny('Exceeds Fluid withdrawal gap or cash limit.')
  if (withdraw && amount > deposited) return deny('Exceeds deposited collateral.')
  if (repay && !full && amount >= debt) return deny('Use Max to settle all accrued debt.')
  const token = deposit || withdraw ? collateral : loan
  const budget = all && repay ? repaymentBudget(debt, loan.balance, confirmed) : undefined
  if ((deposit || repay) && (amount > token.balance || (budget != null && budget < debt))) return deny('Insufficient wallet balance or repayment budget.')
  const collateralAfter = deposited + (deposit ? amount : withdraw ? -amount : 0n)
  const debtAfter = debt + (borrow ? amount + (amount * BigInt(s.fee) + 9999n) / 10000n : repay ? -amount : 0n)
  if ((borrow || repay) && debtAfter && debtAfter < s.minimum) return deny('Below Fluid minimum borrowing. Use Max for full repayment.')
  if (debtAfter && (borrow || withdraw)) {
    if (debtAfter * 10n ** 31n > collateralAfter * s.price * BigInt(s.maxLimit)) return deny('Exceeds liquidation max limit.')
    if (debtAfter * 10n ** 31n > collateralAfter * s.operatePrice * BigInt(s.factor)) return deny('Exceeds Fluid collateral factor.')
  }
  const health = debtAfter ? fluidHealth(collateralAfter, debtAfter, s.price, s.lt) : unleveraged
  const delta = all ? minInt256 : withdraw || repay ? -amount : amount
  const steps: TxStep[] = []
  if (deposit || repay) steps.push(approve(token, budget ?? amount))
  steps.push({ kind: 'call', label: 'Operate T1 vault',
    call: { address: vault, abi: operate, functionName: 'operate', args: [nft, deposit || withdraw ? delta : 0n, borrow || repay ? delta : 0n, user] },
    settle: receipt => {
      const result = parseEventLogs({ abi: operate, logs: receipt.logs }).find(e => isAddressEqual(e.address, vault) &&
        isAddressEqual(e.args.user, user) && isAddressEqual(e.args.to, user) && (!nft || e.args.nftId === nft))
      if (!result) return
      const { col, debt, nftId } = result.args
      const change = deposit || withdraw ? col : debt
      return 'NFT #' + nftId + ' · ' + filled(deposit ? 'Deposited' : repay ? 'Repaid' : borrow ? 'Borrowed' : 'Withdrew',
        change < 0n ? -change : change, input.amount, token.decimals, token.symbol, repay && full, full)
    },
  })
  if (repay) steps.push(approve(loan, 0n))
  return risk({ steps, budget, health, debtAfter, collateralAfter, scaledPrincipal: s.principal,
    repayAll: repay && full ? debt : undefined, assetsReceived: withdraw || borrow ? amount : undefined })
}

export async function fluidNfts(client: PublicClient, chainId: number, user: Address, vault: Address) {
  const address = resolver[chainId]!
  const blockNumber = await latestBlock(client)
  const ids = await client.readContract({ address, abi, blockNumber, functionName: 'positionsNftIdOfUser', args: [user] })
  const vaults = await client.multicall({ blockNumber, allowFailure: false, contracts: ids.map(id =>
    ({ address, abi, functionName: 'vaultByNftId', args: [id] } as const)) })
  return ids.filter((_, i) => isAddressEqual(vaults[i]!, vault))
}

export async function readFluid(client: PublicClient, row: LendingRow, user: Address, nft: bigint): Promise<MarketState> {
  if (row.fluid?.type !== '1') throw new Error('Smart vaults T2–T4 are read-only.')
  const vault = getAddress(row.fluid.address)
  const blockNumber = await latestBlock(client)
  const base = { address: resolver[row.chainId]!, abi, blockNumber }
  const [data, position, registered] = await Promise.all([
    client.readContract({ ...base, functionName: 'getVaultEntireData', args: [vault] }),
    nft ? client.readContract({ ...base, functionName: 'positionByNftId', args: [nft] }) : undefined,
    client.readContract({ ...base, functionName: 'getVaultAddress', args: [BigInt(row.fluid.id)] }),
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
  const price = verifiedLiquidationRate(configs.oraclePriceLiquidate, direct)
  if (!price || !configs.oraclePriceOperate || !configs.liquidationThreshold) throw new Error('Fluid liquidation or operate price unavailable.')
  const debt = p?.borrow ?? 0n, deposited = p?.supply ?? 0n
  const { minimumBorrowing: minimum, withdrawable, borrowable } = limits
  const lt = configs.liquidationThreshold
  // The resolver floors raw net debt × the vault borrow exchange price / 1e12.
  // Invert that floor. For an index >= 1e12 exactly one raw integer fits.
  const index = data.pricesAndRates[7]
  if (index < 10n ** 12n) throw new Error('Cannot verify Fluid debt principal at this exchange price.')
  const principal = (debt * 10n ** 12n + index - 1n) / index
  return { blockNumber, loan, collateral, deposited, debt, minimum, health: fluidHealth(deposited, debt, price, lt) ?? unleveraged,
    max: { borrow: borrowable, withdrawCollateral: min(deposited, withdrawable) },
    description: `T1 · Withdrawal gap ${configs.withdrawalGap / 100}% · Liquidation max ${configs.liquidationMaxLimit / 100}%. Final amounts include protocol rounding.`,
    quote: async (input, confirmed) => planFluid({ user, owner: p?.owner ?? user, vault, nft, deposited, debt, price, lt, loan, collateral,
      factor: configs.collateralFactor, operatePrice: configs.oraclePriceOperate, maxLimit: configs.liquidationMaxLimit,
      fee: configs.borrowFee, withdrawable, borrowable, minimum, principal }, input, confirmed) }
}
