import { decodeFunctionResult, encodeFunctionData, erc20Abi, type Address, type PublicClient } from 'viem'
import { accountLensAbi, lens } from '../../protocols/positions/euler'
import { checkApproval, methodNotFound } from '../../tx/preflight'
import { abi, cv, dv, evc, item, usdc, verifier, weth, type Request } from './route'

export async function simulate(client: PublicClient, blockNumber: bigint, req: Request, account: Address,
  items: ReturnType<typeof item>[], approval: bigint) {
  const { seed, user, direction } = req
  const probe = (address: Address) => item(lens[1], user, encodeFunctionData({
    abi: accountLensAbi, functionName: 'getVaultAccountInfo', args: [account, address],
  }))
  const allowance = (owner: Address) => item(weth, user, encodeFunctionData({ abi: erc20Abi, functionName: 'allowance', args: [owner, cv] }))
  const balances = [account, verifier, evc].flatMap(holder => [weth, usdc].map(token =>
    item(token, user, encodeFunctionData({ abi: erc20Abi, functionName: 'balanceOf', args: [holder] }))))
  const probes = [probe(dv), probe(cv), ...balances, allowance(verifier), allowance(user)]
  const args = [[...items, ...probes]] as const
  const call = { abi, functionName: 'batchSimulation', args } as const
  async function run() {
    if (!seed || approval === seed) {
      return (await client.simulateContract({ ...call, blockNumber, address: evc, account: user })).result
    }
    const grant = (value: bigint) => ({ to: weth, data: encodeFunctionData({ abi: erc20Abi, functionName: 'approve', args: [cv, value] }) })
    try {
      const { results } = await client.simulateCalls({ account: user, blockNumber, calls: [
        ...(approval ? [grant(0n)] : []), grant(seed), { to: evc, data: encodeFunctionData(call) },
      ] })
      if (results.length !== (approval ? 3 : 2) || results.some(r => r.status !== 'success')) throw new Error('EVC preparation failed.')
      results.slice(0, -1).forEach(r => checkApproval(r.data))
      return decodeFunctionResult({ ...call, data: results.at(-1)!.data! })
    } catch (error) {
      if (methodNotFound(error)) return
      throw error
    }
  }
  const result = await run()
  if (!result) return
  const [rows, accounts, vaults] = result
  const release = direction === 'exit' && items.length === 4
  const checkedVaults = release ? [cv] : [cv, dv]
  if (rows.length !== args[0].length || rows.some(r => !r.success) || accounts.some(a => !a.valid) ||
      vaults.some(v => !v.valid) || checkedVaults.some(v => !vaults.some(r => r.checked === v)) ||
      (direction !== 'exit' && !accounts.some(a => a.checked === account))) {
    throw new Error('EVC batch or deferred checks failed. Check the amounts and vault limits.')
  }
  const read = (i: number) => decodeFunctionResult({ abi: accountLensAbi, functionName: 'getVaultAccountInfo', data: rows[items.length + i].result })
  const loan = read(0), col = read(1)
  if (loan.queryFailure || col.queryFailure || loan.account !== account || col.account !== account || loan.vault !== dv ||
      col.vault !== cv || loan.asset !== usdc || col.asset !== weth || loan.shares ||
      rows.slice(items.length + 2, -1).some(r => BigInt(r.result)) ||
      (seed && BigInt(rows.at(-1)!.result)) || (loan.borrowed && (loan.liquidity.queryFailure || !loan.isController ||
        !col.isCollateral || loan.liquidity.account !== account || loan.liquidity.vault !== dv))) {
    throw new Error('Simulated account, balances or permissions inconsistent.')
  }
  if (direction === 'open') {
    const principal = decodeFunctionResult({ abi, functionName: 'borrow', data: rows[2].result })
    if (principal !== req.principal) throw new Error('Unexpected borrow amount.')
    return { loan, col, seedShares: BigInt(rows[5].result), refund: 0n, collateralOut: 0n }
  }
  if (release) {
    return { loan, col, paid: 0n, burned: 0n, refund: 0n, collateralOut: BigInt(rows[2].result) }
  }
  const [, paid] = decodeFunctionResult({ abi, functionName: 'repayWithShares', data: rows[3].result })
  return { loan, col, paid, burned: BigInt(rows[0].result), refund: BigInt(rows[4].result),
    collateralOut: direction === 'exit' ? BigInt(rows[7].result) : 0n }
}
