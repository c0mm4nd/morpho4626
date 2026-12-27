import { batchRepayment } from '../tx/atomic'
import { decodeFunctionResult, encodeFunctionData, erc20Abi, erc4626Abi, getAddress, isAddressEqual, maxUint256, parseAbi, zeroAddress,
  type Address, type ContractFunctionReturnType, type Hex, type PublicClient } from 'viem'
import { min, WAD } from '../pool/math'
import { accountLensAbi, lens } from '../protocols/positions/euler'
import type { LendingRow } from '../protocols/types'
import { latestBlock } from '../tx/guarded'
import { borrowOutcome } from '../tx/outcomes'
import type { TxStep } from '../tx/useTxFlow'
import { subAccount } from '../vault/earnActions'
import { roundingRisk } from '../vault/shareProtection'
import { approve, deny, readToken, repaymentBudget, reportFill, risk, unleveraged, type Input, type MarketState, type Plan } from './common'

// euler-xyz/euler-interfaces addresses/{chainId}/CoreAddresses.json
export const deployments: Record<number, [Address, Address]> = {
  1: ['0x0C9a3dd6b8F28529d72d7f9cE918D493519EE383', '0x29a56a1b8214D9Cf7c5561811750D5cBDb45CC8e'],
  56: ['0xb2E5a73CeE08593d1a076a2AE7A6e02925a640ea', '0x7F53E2755eB3c43824E162F7F6F087832B9C9Df6'],
  130: ['0x2A1176964F5D7caE5406B627Bf6166664FE83c60', '0xbAd8b5BDFB2bcbcd78Cc9f1573D3Aad6E865e752'],
  143: ['0x7a9324E8f270413fa2E458f5831226d99C7477CD', '0xba4Dd672062dE8FeeDb665DD4410658864483f1E'],
  8453: ['0x5301c7dD20bD945D2013b48ed0DEE3A284ca8989', '0x7F321498A801A191a93C840750ed637149dDf8D0'],
  42161: ['0x6302ef0F34100CDDFb5489fbcB6eE1AA95CD1066', '0x78Df1CF5bf06a7f27f2ACc580B934238C1b80D50'],
}
export const evcAbi = parseAbi([
  'struct Item { address targetContract; address onBehalfOfAccount; uint256 value; bytes data; }',
  'function batch(Item[]) payable',
  'function batchSimulation(Item[]) payable returns ((bool success,bytes result)[],(address checked,bool valid,bytes result)[],(address checked,bool valid,bytes result)[])',
  'function getAccountOwner(address) view returns (address)',
  'function isLockdownMode(bytes19) view returns (bool)',
  'function isAccountOperatorAuthorized(address,address) view returns (bool)',
  'function getControllers(address) view returns (address[])',
  'function isCollateralEnabled(address,address) view returns (bool)',
  'function enableCollateral(address,address)',
  'function enableController(address,address)',
])
export const evk = [...erc4626Abi, ...parseAbi([
  'function EVC() view returns (address)',
  'function isProxy(address) view returns (bool)',
  'function LTVList() view returns (address[])',
  'function LTVBorrow(address) view returns (uint16)',
  'function debtOfExact(address) view returns (uint256)',
  'function interestAccumulator() view returns (uint256)',
  'function cash() view returns (uint256)',
  'function repay(uint256,address) returns (uint256)',
  'function borrow(uint256,address) returns (uint256)',
  'function disableController()',
])] as const

type Pair = { user: Address; account: Address; evc: Address; vault: Address; col: Address; controller: boolean; enabled: boolean }
type Info = ContractFunctionReturnType<typeof accountLensAbi, 'view', 'getVaultAccountInfo'>
const item = (targetContract: Address, onBehalfOfAccount: Address, data: Hex) => ({ targetContract, onBehalfOfAccount, value: 0n, data })

export function eulerItems(pair: Pair, { action, amount, full }: Input, shares: bigint) {
  const { user, account, vault, col, evc, controller, enabled } = pair
  const items: ReturnType<typeof item>[] = []
  const enable = (functionName: 'enableController' | 'enableCollateral', target: Address) =>
    items.push(item(evc, zeroAddress, encodeFunctionData({ abi: evcAbi, functionName, args: [account, target] })))
  if (action === 'supplyCollateral') {
    items.push(item(col, user, encodeFunctionData({ abi: evk, functionName: 'deposit', args: [amount, account] })))
    if (!enabled) enable('enableCollateral', col)
  } else if (action === 'borrow') {
    if (!controller) enable('enableController', vault)
    items.push(item(vault, account, encodeFunctionData({ abi: evk, functionName: 'borrow', args: [amount, user] })))
  } else if (action === 'repay') {
    items.push(item(vault, user, encodeFunctionData({ abi: evk, functionName: 'repay', args: [full ? maxUint256 : amount, account] })))
    if (full && controller) items.push(item(vault, account, encodeFunctionData({ abi: evk, functionName: 'disableController' })))
  } else if (action === 'withdrawCollateral') {
    items.push(item(col, account, encodeFunctionData({ abi: evk, functionName: full ? 'redeem' : 'withdraw', args: [full ? shares : amount, user, account] })))
  } else throw new Error('Unsupported EVC action.')
  return items
}

export function validateAccount(user: Address, account: Address, owner: Address, locked: boolean, operators: readonly boolean[]) {
  if (locked) throw new Error('EVC prefix in lockdown.')
  if (account.slice(0, 40).toLowerCase() !== user.slice(0, 40).toLowerCase() || owner !== zeroAddress && !isAddressEqual(owner, user)) {
    throw new Error('EVC prefix belongs to another wallet.')
  }
  if (operators.some(Boolean)) throw new Error('Unexpected EVC operator authorization. Review operators in Euler.')
}

export function eulerHealth(debt: bigint, l: Info['liquidity']) {
  if (!debt) return unleveraged
  if (l.queryFailure || !l.liabilityLiquidation) throw new Error('AccountLens liquidation values unavailable.')
  return l.collateralLiquidation * WAD / l.liabilityLiquidation
}

export async function eulerChoices(client: PublicClient, vault: Address) {
  const blockNumber = await latestBlock(client)
  const list = await client.readContract({ address: vault, abi: evk, functionName: 'LTVList', blockNumber })
  const names = await client.multicall({ blockNumber, contracts: list.map(address => ({ address, abi: erc20Abi, functionName: 'symbol' } as const)) })
  return list.map((address, i) => ({ address, label: names[i]?.result ?? address }))
}

export async function readEuler(client: PublicClient, row: LendingRow, user: Address, id: number, col: Address): Promise<MarketState> {
  const { chainId } = row
  const vault = getAddress(row.key.split(':')[2]!)
  const account = subAccount(user, id)
  const [evc, factory] = deployments[chainId]!
  const blockNumber = await latestBlock(client)
  const base = { address: evc, abi: evcAbi }
  const debtVault = { address: vault, abi: evk }
  const collateralVault = { address: col, abi: evk }
  const lensCall = { address: lens[chainId]!, abi: accountLensAbi, functionName: 'getVaultAccountInfo', args: [account, vault] } as const
  const options = { blockNumber, allowFailure: false } as const
  const [checks, operators] = await Promise.all([
    client.multicall({ ...options, contracts: [
      { ...base, functionName: 'getAccountOwner', args: [account] },
      { ...base, functionName: 'isLockdownMode', args: [user.slice(0, 40) as Hex] },
      { ...base, functionName: 'getControllers', args: [account] },
      { ...base, functionName: 'isCollateralEnabled', args: [account, col] },
      { address: factory, abi: evk, functionName: 'isProxy', args: [vault] },
      { address: factory, abi: evk, functionName: 'isProxy', args: [col] },
      { ...debtVault, functionName: 'EVC' }, { ...collateralVault, functionName: 'EVC' },
      { ...debtVault, functionName: 'LTVList' }, { ...debtVault, functionName: 'LTVBorrow', args: [col] },
    ] }),
    client.multicall({ ...options, contracts: [...new Set([account, user])].flatMap(holder =>
      [user, col, vault, evc].map(operator => ({ ...base, functionName: 'isAccountOperatorAuthorized', args: [holder, operator] } as const))) }),
  ])
  const [owner, locked, controllers, enabled, validLoan, validCol, connector, colConnector, list, ltv] = checks
  validateAccount(user, account, owner, locked, operators)
  if (!validLoan || !validCol || evc !== connector || evc !== colConnector || !list.includes(col)) throw new Error('Select a verified EVK collateral pair.')
  if (controllers.length > 1 || controllers.some(v => v !== vault)) throw new Error('This sub-account uses a different controller. Select its borrow vault.')
  const controller = controllers.length === 1
  const pair = { user, account, evc, vault, col, enabled, controller }
  const [info, asset, token, shares, cash, colCash, exact, accumulator, cap] = await client.multicall({ ...options, contracts: [
    lensCall, { ...debtVault, functionName: 'asset' }, { ...collateralVault, functionName: 'asset' },
    { ...collateralVault, functionName: 'balanceOf', args: [account] },
    { ...debtVault, functionName: 'cash' }, { ...collateralVault, functionName: 'cash' },
    { ...debtVault, functionName: 'debtOfExact', args: [account] }, { ...debtVault, functionName: 'interestAccumulator' },
    { ...collateralVault, functionName: 'maxDeposit', args: [account] },
  ] })
  function verify(data: Info) {
    if (data.queryFailure || data.account !== account || data.vault !== vault || data.asset !== asset ||
        (data.borrowed && (!data.isController || data.liquidity.account !== account || data.liquidity.vault !== vault))) {
      throw new Error('AccountLens returned an inconsistent position.')
    }
    return eulerHealth(data.borrowed, data.liquidity)
  }
  const health = verify(info)
  const debt = info.borrowed
  const preview = (functionName: 'previewDeposit' | 'previewWithdraw' | 'previewRedeem', value: bigint) =>
    client.readContract({ ...collateralVault, blockNumber, functionName, args: [value] })
  const [loan, collateral, deposited] = await Promise.all([
    readToken(client, blockNumber, user, asset, vault, row.loan),
    readToken(client, blockNumber, user, token, col), preview('previewRedeem', shares),
  ])
  // EVC batchSimulation executes the same deferred checks as batch. The trailing lens
  // read runs in the simulated post-state only and is never included in signed calldata.
  async function simulate(items: ReturnType<typeof eulerItems>, principal?: bigint) {
    const probe = item(lensCall.address, user, encodeFunctionData(lensCall))
    const { result: [results, accounts, vaults] } = await client.simulateContract({ ...base, account: user, blockNumber,
      functionName: 'batchSimulation', args: [[...items, probe]] })
    if (accounts.some(r => !r.valid)) throw new Error('Controller liquidity check failed. Reduce the borrow or withdrawal.')
    if (vaults.some(r => !r.valid) || results.length !== items.length + 1 || results.some(r => !r.success)) throw new Error('EVC simulation failed. Check limits and vault status.')
    if (principal != null) {
      // The borrow is the last item before the lens, even when enabling a controller.
      const received = decodeFunctionResult({ abi: evk, functionName: 'borrow', data: results[items.length - 1]!.result })
      if (received !== principal) throw new Error('Simulated borrowing differs from your input.')
    }
    const after = decodeFunctionResult({ ...lensCall, data: results.at(-1)!.result })
    return { health: verify(after), debtAfter: after.borrowed }
  }
  return { blockNumber, loan, collateral, deposited, debt, minimum: 0n, health,
    max: { borrow: cash, supplyCollateral: min(cap, collateral.balance), withdrawCollateral: min(deposited, colCash) },
    description: `Controller ${controller ? 'enabled' : 'off'} · Collateral ${enabled ? 'enabled' : 'off'} · Borrow LTV ${ltv / 100}%`,
    quote: async (input, confirmed) => {
      const { action, full, amount } = input
      const repay = action === 'repay', deposit = action === 'supplyCollateral', withdraw = action === 'withdrawCollateral'
      if (amount <= 0n || amount >= maxUint256) return deny('Invalid amount.')
      if (deposit && (!ltv || amount > cap)) return deny('Collateral disabled or deposit cap exceeded.')
      if (action === 'borrow' && (!enabled || !ltv)) return deny('Enable eligible collateral on this account first.')
      if (action === 'borrow' && amount > cash) return deny('Insufficient vault cash.')
      if (withdraw && (full ? deposited : amount) > min(deposited, colCash)) return deny('Exceeds collateral or vault cash.')
      if (repay && (!debt || !full && amount >= debt)) return deny('Use Max to clear debt and disable the controller.')
      const funding = deposit ? collateral : repay ? loan : undefined
      const budget = repay && full ? repaymentBudget(debt, loan.balance, confirmed) : undefined
      if (funding && ((budget ?? amount) > funding.balance || budget != null && budget < debt)) return deny('Insufficient wallet balance or repayment budget.')
      const minted = deposit ? await preview('previewDeposit', amount) : undefined
      const burned = withdraw ? full ? shares : await preview('previewWithdraw', amount) : undefined
      if (burned != null && burned > shares) return deny('Exceeds collateral shares.')
      const collateralAfter = deposit || withdraw ? await preview('previewRedeem', shares + (minted ?? 0n) - (burned ?? 0n)) : deposited
      const redeemable = minted != null ? await preview('previewRedeem', minted) : undefined
      const rounding = deposit ? roundingRisk(amount, redeemable!)
        : withdraw ? roundingRisk(deposited - collateralAfter, full ? deposited : amount) : undefined
      if (rounding === 'block') return deny('Rounding loss of at least 1%.')
      const items = eulerItems(pair, input, shares)
      const steps: TxStep[] = []
      if (funding) steps.push(approve(funding, budget ?? amount))
      steps.push({ kind: 'call', label: 'Execute EVC batch', call: { ...base, functionName: 'batch', args: [items] } })
      if (repay) steps.push(approve(loan, 0n))
      reportFill(steps, withdraw ? collateral : loan, user, input)
      const needsApproval = funding && await client.readContract({ address: funding.address, abi: erc20Abi, blockNumber,
        functionName: 'allowance', args: [user, funding.spender] }) < (budget ?? amount)
      const simulated = await simulate(needsApproval ? [] : items, action === 'borrow' ? amount : undefined)
      // Without allowance the funding transfer cannot be simulated yet. These two
      // operations only add cover or reduce debt. Keep the current HF as a lower
      // bound until the exact simulation after approval, before signing batch.
      const outcome = needsApproval ? { health: repay && full ? unleveraged : simulated.health,
        debtAfter: repay ? full ? 0n : debt - amount : debt } : simulated
      return risk({ ...outcome, steps: repay && full ? batchRepayment(steps) : steps, budget, collateralAfter, sharesReceived: minted, sharesSpent: burned,
        redeemable, borrow: action === 'borrow' ? borrowOutcome(debt, amount) : undefined,
        repayCollateral: shares, scaledPrincipal: exact * 10n ** 27n / accumulator >> 31n, repayAll: repay && full ? debt : undefined,
        assetsReceived: withdraw ? full ? deposited : amount : action === 'borrow' ? amount : undefined,
        note: [rounding && 'Rounding loss ≥ 0.1%.', needsApproval && 'Health is a lower bound until the funded batch is simulated after approval.',
          repay && full && 'Max clears debt and disables the controller.'].filter(Boolean).join(' ') })
    } }
}
