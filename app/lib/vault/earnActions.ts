import {
  encodeFunctionData, erc20Abi, erc4626Abi, getAddress, isAddressEqual, parseAbi, toHex, zeroAddress,
  type Address, type PublicClient,
} from 'viem'
import { latestBlock, type ActionPlan } from '@/lib/tx/guarded'
import { planVaultAction, type VaultAction } from './vaultActions'

const extraAbi = parseAbi([
  'function withdrawQueueLength() view returns (uint256)',
  'function MOOLAH() view returns (address)',
  'function paused() view returns (bool)',
  'function minDeposit() view returns (uint256)',
  'function EVC() view returns (address)',
  'function getAccountOwner(address) view returns (address)',
  'function isLockdownMode(bytes19) view returns (bool)',
  'function getControllers(address) view returns (address[])',
  'function batch((address targetContract,address onBehalfOfAccount,uint256 value,bytes data)[] items) payable',
])
export type EarnTarget = {
  vault: Address; asset: Address; decimals: number; kind: string; user: Address; subId: number
}

export function subAccount(user: Address, id: number) {
  if (!Number.isInteger(id) || id < 0 || id > 255) throw new Error('Choose an EVC sub-account from 0 to 255.')
  return getAddress(toHex(BigInt(user) ^ BigInt(id), { size: 20 }))
}

export async function readEarn(client: PublicClient, target: EarnTarget) {
  const { vault, asset, decimals, kind, user, subId } = target
  const euler = kind === 'Euler EVK' || kind === 'Euler Earn'
  const queued = kind === 'Euler Earn' || kind === 'Lista vault'
  if (!euler && !queued && kind !== 'Spark Savings' && kind !== 'Fluid fToken') throw new Error('Unsupported vault type.')
  if (!euler && subId) throw new Error('Sub-accounts are only supported on Euler.')
  if (/^0x(e{40}|0{40})$/i.test(asset)) throw new Error('Native deposits are unsupported. Use a wrapped token.')
  const owner = subAccount(user, subId)
  const blockNumber = await latestBlock(client)
  const base = { address: vault, abi: erc4626Abi }
  // Fluid computes the Liquidity withdrawal limit internally. Lista and Euler Earn simulate
  // their queues inside maxWithdraw/maxRedeem, including liquidity of each strategy.
  const [underlying, scale, assetBalance, shares, maxDeposit, maxWithdraw, maxRedeem, allowance] = await client.multicall({
    blockNumber, allowFailure: false, contracts: [
      { ...base, functionName: 'asset' },
      { address: asset, abi: erc20Abi, functionName: 'decimals' },
      { address: asset, abi: erc20Abi, functionName: 'balanceOf', args: [user] },
      { ...base, functionName: 'balanceOf', args: [owner] },
      { ...base, functionName: 'maxDeposit', args: [owner] },
      { ...base, functionName: 'maxWithdraw', args: [owner] },
      { ...base, functionName: 'maxRedeem', args: [owner] },
      { address: asset, abi: erc20Abi, functionName: 'allowance', args: [user, vault] },
    ],
  })
  if (!isAddressEqual(asset, underlying) || decimals !== scale) throw new Error('Listed asset or decimals do not match this vault.')
  const [userAssets, queue, evc, minimum, moolah] = await Promise.all([
    shares ? client.readContract({ ...base, blockNumber, functionName: 'previewRedeem', args: [shares] }) : 0n,
    queued ? client.readContract({ blockNumber, address: vault, abi: extraAbi, functionName: 'withdrawQueueLength' }) : undefined,
    euler ? client.readContract({ blockNumber, address: vault, abi: extraAbi, functionName: 'EVC' }) : undefined,
    kind === 'Fluid fToken' ? client.readContract({ blockNumber, address: vault, abi: extraAbi, functionName: 'minDeposit' }) : 0n,
    kind === 'Lista vault' ? client.readContract({ blockNumber, address: vault, abi: extraAbi, functionName: 'MOOLAH' }) : undefined,
  ])
  if (moolah && await client.readContract({ blockNumber, address: moolah, abi: extraAbi, functionName: 'paused' })) {
    throw new Error('Lista Moolah is paused.')
  }
  let controlled = false
  if (evc) {
    const connector = { address: evc, abi: extraAbi }
    const [registered, locked, controllers] = await client.multicall({
      blockNumber, allowFailure: false, contracts: [
        { ...connector, functionName: 'getAccountOwner', args: [owner] },
        { ...connector, functionName: 'isLockdownMode', args: [user.slice(0, 40) as Address] },
        { ...connector, functionName: 'getControllers', args: [owner] },
      ],
    })
    if (locked) throw new Error('EVC account is in lockdown mode.')
    if (registered !== zeroAddress && !isAddressEqual(registered, user)) throw new Error('EVC prefix belongs to another wallet.')
    controlled = controllers.length > 0
  }
  // MetaMorpho-style vaults convert the floored asset limit back to shares, rounding
  // down twice. Accept only this exact shortfall, never a zero or illiquid redemption.
  const rounded = queued && maxRedeem > 0n && maxRedeem < shares && maxWithdraw === userAssets &&
    maxRedeem === await client.readContract({ ...base, blockNumber, functionName: 'convertToShares', args: [userAssets] })
  return { ...target, owner, allowance, assetBalance, shares, maxDeposit, maxWithdraw, maxRedeem, userAssets, queue, evc, minimum, controlled, rounded, blockNumber }
}

export type EarnState = Awaited<ReturnType<typeof readEarn>>
export type EarnInput = { action: VaultAction; amount: bigint; isMax: boolean }
const deny = (error: string): ActionPlan => ({ steps: [], error })

export function planEarn(state: EarnState, input: EarnInput): ActionPlan {
  const { owner, user, vault, kind, shares, maxRedeem, maxWithdraw, maxDeposit, userAssets, evc } = state
  const { action, amount } = input
  const all = action === 'withdraw' && amount === userAssets && !!shares
  if (action === 'deposit') {
    if (amount && amount < state.minimum) return deny('Below Fluid minimum deposit.')
    if (amount > maxDeposit || !maxDeposit) return deny('Deposits disabled or above maxDeposit.')
  } else {
    if (state.queue === 0n) return deny('The withdrawal queue is empty.')
    if (shares && !maxRedeem) return deny(state.controlled ? 'EVC controller restricts withdrawals.' :
      `${kind} does not allow synchronous redemption now. Check liquidity and withdrawal limits.`)
    if (input.isMax && amount !== maxWithdraw) return deny('Withdrawable amount changed. Review and select Max again.')
    if (amount > maxWithdraw || (all && maxRedeem < shares && !state.rounded)) {
      return deny(kind === 'Fluid fToken' ? 'Exceeds Fluid withdrawal limit or cash.' :
        state.queue != null ? 'Insufficient liquidity in the withdrawal queue.' : 'Exceeds vault redemption limits.')
    }
  }
  const plan = planVaultAction({ ...state, ...input, isMax: all, owner })
  if (evc) {
    // Deposit spends the wallet's underlying, crediting the selected account. Withdrawal
    // authenticates that account and always pays the wallet, never a derived address.
    for (const step of plan.steps) if (step.kind === 'call') {
      const data = encodeFunctionData(step.call)
      step.call = { address: evc, abi: extraAbi, functionName: 'batch', args: [[{
        targetContract: vault, onBehalfOfAccount: action === 'deposit' ? user : owner, value: 0n, data,
      }]] }
    }
  }
  return { ...plan, confirmedAmount: all ? shares : amount }
}

export async function rebuildEarn(client: PublicClient, target: EarnTarget, input: EarnInput) {
  const state = await readEarn(client, target)
  const plan = planEarn(state, input)
  if (plan.error) return plan
  const { vault: address, blockNumber } = state
  if (input.action === 'deposit') {
    const shares = await client.readContract({ address, blockNumber, abi: erc4626Abi, functionName: 'previewDeposit', args: [input.amount] })
    if (!shares) return deny('Deposit would mint zero shares.')
  } else if (input.amount !== state.userAssets) {
    const shares = await client.readContract({ address, blockNumber, abi: erc4626Abi, functionName: 'previewWithdraw', args: [input.amount] })
    if (shares > state.maxRedeem) return deny('Exceeds redeemable shares.')
  }
  return plan
}
