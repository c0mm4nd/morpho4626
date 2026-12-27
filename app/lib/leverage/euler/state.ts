import { encodePacked, zeroAddress, type Address, type Hex, type PublicClient } from 'viem'
import { validateAccount } from '../../lending/euler'
import { activeOperators, OperatorError } from './operators'
import { permissionRead } from '../permissions'
import { requireCleared, type Direction } from '../execution'
import { abi, cv, dv, evc, factory, implementation, oracle, pair, usd, usdc, v2Factory, verifier, weth } from './route'

export type State = Awaited<ReturnType<typeof readState>>

export async function readState(client: PublicClient, blockNumber: bigint, user: Address, account: Address) {
  const opts = { blockNumber, allowFailure: false, batchSize: 8192 } as const
  const connector = { address: evc, abi }
  const debt = { address: dv, abi }, collateral = { address: cv, abi }
  const pool = { address: pair, abi }
  const balance = (address: Address, owner: Address) => ({ address, abi, functionName: 'balanceOf', args: [owner] } as const)
  const allowance = (owner: Address) => permissionRead(owner, { token: weth, kind: 'allowance', spender: cv })
  const participants = [user, cv, dv, evc, verifier, pair]
  const [config, data, operators, transit] = await Promise.all([
    client.multicall({ ...opts, contracts: [
      { address: factory, abi, functionName: 'getProxyConfig', args: [cv] },
      { address: factory, abi, functionName: 'getProxyConfig', args: [dv] },
      { address: factory, abi, functionName: 'isProxy', args: [cv] },
      { address: factory, abi, functionName: 'isProxy', args: [dv] },
      { ...collateral, functionName: 'EVC' }, { ...debt, functionName: 'EVC' },
      { ...collateral, functionName: 'hookConfig' }, { ...debt, functionName: 'hookConfig' },
      { ...collateral, functionName: 'asset' }, { ...debt, functionName: 'asset' },
      { ...debt, functionName: 'LTVBorrow', args: [cv] }, { ...debt, functionName: 'LTVLiquidation', args: [cv] },
      { address: v2Factory, abi, functionName: 'getPair', args: [usdc, weth] },
      { ...pool, functionName: 'token0' }, { ...pool, functionName: 'token1' },
      { ...debt, functionName: 'convertToAssets', args: [1_000_000n] },
    ] }),
    client.multicall({ ...opts, contracts: [
      { ...connector, functionName: 'getAccountOwner', args: [account] },
      { ...connector, functionName: 'isLockdownMode', args: [user.slice(0, 40) as Hex] },
      { ...connector, functionName: 'getControllers', args: [account] },
      { ...connector, functionName: 'getCollaterals', args: [account] },
      balance(cv, account), balance(dv, account), balance(weth, user), balance(usdc, user),
      { ...debt, functionName: 'debtOfExact', args: [account] },
      { ...debt, functionName: 'interestAccumulator' },
      { ...debt, functionName: 'cash' }, balance(usdc, dv),
      { ...pool, functionName: 'getReserves' }, balance(usdc, pair), balance(weth, pair),
      allowance(user), allowance(verifier),
      { ...collateral, functionName: 'cash' }, { ...collateral, functionName: 'maxDeposit', args: [account] },
    ] }),
    client.multicall({ ...opts, contracts: [account, user].flatMap(holder =>
      participants.map(operator =>
        ({ ...connector, functionName: 'isAccountOperatorAuthorized', args: [holder, operator] } as const))) }),
    client.multicall({ ...opts, contracts: [account, verifier, evc].flatMap(holder => [balance(weth, holder), balance(usdc, holder)]) }),
  ])
  const borrowLtv = config[10], liquidation = config[11]
  const [owner, locked, controllers, collaterals, shares, dShares, walletC, walletD, exact, index, cash, held,
    reserves, balanceD, balanceC, approval, temporary, colCash, cap] = data

  const amount = (exact + (1n << 31n) - 1n) >> 31n
  requireCleared([...transit, held - cash, dShares], [temporary], [])
  return { owner, locked, shares, exact, index, debt: amount, walletC, walletD, reserves, approval, cash, colCash, cap, liquidation, borrowLtv,
    controllers, collaterals, operators, transit, temporary, dShares, surplus: held - cash,
    config, balanceD, balanceC, participants }
}

function checkConfiguration({ config, reserves, balanceD, balanceC, index }: State) {
  const [cProxy, dProxy, validC, validD, cEvc, dEvc, cHook, dHook, cAsset, dAsset, borrowLtv, liquidation, direct, t0, t1, rate] = config
  const metadata = (token: Address) => encodePacked(['address', 'address', 'address'], [token, oracle, usd])
  if (!validC || !validD || cProxy[1] !== implementation || dProxy[1] !== implementation ||
      cProxy[2] !== metadata(weth) || dProxy[2] !== metadata(usdc) || cEvc !== evc || dEvc !== evc ||
      cAsset !== weth || dAsset !== usdc || !borrowLtv || !liquidation || !index || rate < 1_000_000n || rate >= 2_000_000n ||
      [cHook, dHook].some(([target, ops]) => target !== zeroAddress || ops !== 0)) {
    throw new Error('Unsupported Euler vault configuration.')
  }
  if (direct !== pair || t0 !== usdc || t1 !== weth || balanceD !== reserves[0] || balanceC !== reserves[1]) {
    throw new Error('Direct pair missing or reserves out of sync.')
  }
}

type Position = Pick<State, 'debt' | 'shares' | 'controllers' | 'collaterals'>
function empty(p: Position) {
  return !p.debt && !p.shares && !p.controllers.length && !p.collaterals.length
}

function exclusive(p: Position) {
  return p.shares > 0n && p.controllers.length === 1 && p.controllers[0] === dv &&
    p.collaterals.length === 1 && p.collaterals[0] === cv
}

export function checkAdmission(p: Position, direction: Direction) {
  if (direction === 'open' ? empty(p) : exclusive(p) && (p.debt || direction === 'exit')) return
  if (exclusive(p) && !p.debt) throw new Error('Debt cleared. Use Full exit to disable the controller and recover WETH.')
  throw new Error('Choose an empty sub-account or an exclusive eWETH-2 / eUSDC-2 position.')
}

export function checkSettlement(p: Position, direction: Direction) {
  if (direction === 'exit' ? !empty(p) : !exclusive(p) || (direction === 'open' && !p.debt)) {
    throw new Error('Unexpected Euler position after settlement.')
  }
}

export async function admission(client: PublicClient, block: bigint, user: Address, account: Address, direction: Direction) {
  const [state, active] = await Promise.all([readState(client, block, user, account), activeOperators(client, account, block)])
  const known = state.participants.filter((_, i) => state.operators[i])
  const grants = [...new Set([...active, ...known])]
  validateAccount(user, account, state.owner, state.locked, grants.length ? [] : state.operators.slice(state.participants.length))
  if (grants.length) throw new OperatorError(account, grants)
  checkConfiguration(state)
  checkAdmission(state, direction)
  return state
}
