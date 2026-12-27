import { getChainAddresses, type MarketId } from '@morpho-org/blue-sdk'
import { fetchAccrualPosition } from '@morpho-org/blue-sdk-viem'
import { expect, it, vi } from 'vitest'
import { createPublicClient, createWalletClient, encodeFunctionData, erc20Abi, http, toHex, type Address, type Hex } from 'viem'
import { generatePrivateKey, privateKeyToAccount } from 'viem/accounts'
import { mainnet } from 'viem/chains'
import { planMarketAction } from '../../app/lib/blue/marketActions'
import { positionGuard } from '../../app/lib/blue/positionGuard'
import type { Input, Plan } from '../../app/lib/lending/common'
import { readEuler } from '../../app/lib/lending/euler'
import { fluidNfts, readFluid } from '../../app/lib/lending/fluid'
import { readLista } from '../../app/lib/lending/lista'
import { markets, usdc, weth } from '../../app/lib/leverage/pool/route'
import { planPool } from '../../app/lib/pool/actions'
import { readPool } from '../../app/lib/pool/read'
import type { LendingRow } from '../../app/lib/protocols/types'
import { batchData, implementation } from '../atomicWallet'
import { batchRequest, repaymentVerifier, sendRepayment } from '../../app/lib/tx/atomic'
import { withPermission } from '../../app/lib/leverage/permissions'
import { guardedSteps } from '../../app/lib/tx/guarded'
import { approveData, preflight } from '../../app/lib/tx/preflight'
import { transfers } from '../../app/lib/tx/settlement'
import type { TxStep } from '../../app/lib/tx/useTxFlow'

const wsteth = '0x7f39C581F595B53c5cb19bD0b3f8dA6c935E2Ca0'
const blue = '0xc54d7acf14de29e0e5527cabd7a576506870346a78a11a6762e2cca66322ec41' as MarketId
const lista = '0x497257af5216a1ab40a6671a05c69946c2df942a4d4d07a5f0081355eea1aa7b'
const fluid = '0x1982cc7b1570c2503282d0a0b41f69b3b28fdcc3'
const evk = '0x797dd80692c3b2dadabce8e30c07fde5307d48a9'
const collateral = '0xD8b27CF359b7D15710a5BE299AF6e7Bf904984C2'
const gas = { gas: 10000000n, maxFeePerGas: 50000000000n, maxPriorityFeePerGas: 1000000000n }

it.skipIf(process.env.OSAKA_REPAY !== '1').each(['aave', 'spark', 'lista', 'euler', 'eulerDust', 'fluid', 'morpho'] as const)(
  'settles %s Max from an EOA and reverts the signed payment above budget', async scenario => {
    const protocol = scenario === 'eulerDust' ? 'euler' : scenario
    const transport = http('http://127.0.0.1:19963', { retryCount: 0, timeout: 180000 })
    const client = createPublicClient({ chain: mainnet, transport, cacheTime: 0 })
    const rpc = (method: string, ...params: unknown[]) => client.transport.request({ method, params })
    expect(await rpc('anvil_nodeInfo')).toMatchObject({ hardFork: 'Osaka', forkConfig: { forkBlockNumber: 26717329 } })
    expect(await client.getChainId()).toBe(1)
    expect(await client.getBlockNumber()).toBe(26717329n)
    const account = privateKeyToAccount(generatePrivateKey())
    const user = account.address
    const wallet = createWalletClient({ chain: mainnet, transport, account })
    let time = (await client.getBlock()).timestamp
    const clock = vi.spyOn(Date, 'now').mockImplementation(() => Number(time) * 1000)
    const next = () => rpc('evm_setNextBlockTimestamp', Number(++time))
    async function branch(run: () => Promise<void>) {
      const id = await rpc('evm_snapshot')
      const start = time
      try { await run() } finally {
        expect(await rpc('evm_revert', id)).toBe(true)
        time = start
      }
    }
    const balance = (address: Address) => client.readContract({ address, abi: erc20Abi, functionName: 'balanceOf', args: [user] })
    async function mined(hash: Hex, status = 'success') {
      const receipt = await client.waitForTransactionReceipt({ hash, pollingInterval: 100 })
      expect(receipt.status, hash).toBe(status)
      return receipt
    }
    async function send(to: Address, data: Hex, value = 0n) {
      await next()
      return mined(await wallet.sendTransaction({ to, data, value, ...gas }))
    }
    async function fund(token: Address, from: Address, amount: bigint) {
      await rpc('anvil_impersonateAccount', from)
      try {
        await rpc('anvil_setBalance', from, toHex(10n ** 18n))
        await next()
        await mined(await rpc('eth_sendTransaction', { from, to: token, gas: '0x50000',
          data: encodeFunctionData({ abi: erc20Abi, functionName: 'transfer', args: [user, amount] }) }) as Hex)
      } finally { await rpc('anvil_stopImpersonatingAccount', from) }
    }
    const pool = protocol === 'aave' || protocol === 'spark'
    const byShares = protocol === 'lista' || protocol === 'morpho'
    const amount = byShares ? 5n * 10n ** 16n : scenario === 'eulerDust' ? 2000n : 40000000n
    const market = protocol === 'lista' ? lista : protocol === 'fluid' ? fluid : evk
    const row = { chainId: 1, protocol, key: [protocol, 1, market].join(':'),
      fluid: protocol === 'fluid' ? { type: '1', id: '14', address: fluid } : undefined } as LendingRow
    let nft = 0n
    const read = async () => {
      if (pool) {
        const target = { user, protocol, chainId: 1, pool: markets[protocol].pool, asset: usdc, decimals: 6 } as const
        const state = await readPool(client, target)
        return { debt: state.reserve.debt, quote: async (input: Input, confirmed?: Plan) => {
          const action = input.action === 'supplyCollateral' ? 'supply' : input.action
          if (action !== 'supply' && action !== 'borrow' && action !== 'repay') throw Error('Unexpected Pool action')
          const s = action === 'supply' ? await readPool(client, { ...target, asset: weth, decimals: 18 }) : state
          return planPool(s, { ...input, action },
            confirmed?.steps[0]?.kind === 'repayAll' ? confirmed.steps[0].amount : undefined)
        } }
      }
      if (protocol === 'morpho') {
        const p = (await fetchAccrualPosition(user, blue, client, { chainId: 1 })).accrueInterest(time)
        return { debt: p.borrowAssets, quote: async (input: Input) => {
          const plan = planMarketAction({ ...input, isMax: input.full, user, morpho: getChainAddresses(1).morpho,
            position: p, loanBalance: await balance(weth), collateralBalance: await balance(wsteth) })
          return { ...plan, steps: plan.steps.map(step => step.kind === 'repayAll'
            ? { ...step, beforeSign: positionGuard(client, 1, user, p) } : step) }
        } }
      }
      if (protocol === 'lista') return readLista(client, row, user)
      if (protocol === 'fluid') return readFluid(client, row, user, nft)
      return readEuler(client, row, user, 1, collateral)
    }
    const setup = async (action: 'supplyCollateral' | 'borrow', amount: bigint) => {
      const plan = await (await read()).quote({ action, amount, full: false })
      expect(plan.error).toBeUndefined()
      for (const step of plan.steps) {
        if (step.kind === 'approve') await send(step.token, approveData(step))
        else if (step.kind === 'call') await send(step.call.address, encodeFunctionData(step.call))
        else throw Error('Unexpected setup step')
      }
    }
    try { await branch(async () => {
      await rpc('anvil_setBalance', user, toHex(10n ** 19n))
      await send(weth, '0x', 10n ** 18n)
      if (byShares || protocol === 'fluid') await fund(wsteth, '0x0B925eD163218f6662a35e0f0371Ac234f9E9371', 2n * 10n ** 17n)
      if (!byShares) await fund(usdc, '0x55fe002aeff02f77364de339a1292923a15844b8', 100000000n)
      await setup('supplyCollateral', 2n * 10n ** 17n)
      if (protocol === 'fluid') nft = (await fluidNfts(client, 1, user, fluid))[0]
      await setup('borrow', amount)
      const state = await read()
      const input = { action: 'repay', amount: state.debt, full: true } as const
      const preview = await state.quote(input)
      expect(preview.error).toBeUndefined()
      let steps: TxStep[] = preview.steps
      if (protocol !== 'morpho') {
        const [task] = guardedSteps(preview, async () => (await read()).quote(input, preview))
        if (task?.kind !== 'task') throw Error('Missing refresh')
        steps = await task.run() || []
      }
      const [step] = steps
      if (step?.kind !== 'repayAll') throw Error('Missing Max payment')
      const { token, spender, amount: cap } = step
      const allowance = () => client.readContract({ address: token, abi: erc20Abi, functionName: 'allowance', args: [user, spender] })
      const approve = (amount: bigint) => send(token, encodeFunctionData({ abi: erc20Abi, functionName: 'approve', args: [spender, amount] }))
      if (pool) await branch(async () => {
        // Leave enough to repay but one unit less than the original approval.
        const amount = await balance(token) - cap + 1n
        await send(token, encodeFunctionData({ abi: erc20Abi, functionName: 'transfer', args: [weth, amount] }))
        const [task] = guardedSteps(preview, async () => (await read()).quote(input, preview))
        if (task.kind !== 'task') throw Error('Missing initial refresh')
        await expect(task.run()).rejects.toThrow(/budget changed/)
      })
      if (byShares) await branch(async () => {
        await next()
        await mined(await wallet.sendTransaction({ to: user, data: batchData([]), ...gas,
          authorizationList: [await wallet.signAuthorization({ contractAddress: implementation, executor: 'self' })] }))
        const calls = withPermission({ kind: 'allowance', token, spender, amount: cap }, undefined, step.call)
        const data = batchData(batchRequest(user, 1, calls).params[0].calls)
        const verify = repaymentVerifier(client, step)!
        const nonce = await client.getTransactionCount({ address: user })
        await step.beforeSign!()
        await branch(async () => {
          const signed = await wallet.signTransaction({ to: user, data, ...gas, nonce: nonce + 1 })
          await setup('borrow', amount)
          await next()
          const receipt = await mined(await client.sendRawTransaction({ serializedTransaction: signed }))
          expect(await allowance()).toBe(0n)
          expect((await read()).debt).toBeGreaterThan(0n)
          await expect(verify(receipt)).rejects.toThrow(/debt remains .*WETH.*repay again/)
          console.log(protocol, { atomicRemaining: (await read()).debt, hash: receipt.transactionHash })
        })
        await expect(verify(await send(user, data))).resolves.toMatch(/fully repaid/i)
        expect(await allowance()).toBe(0n)
      })
      await approve(cap)
      const provider = { request: async ({ method }: { method: string }) => {
        expect(method).toBe('wallet_getCapabilities')
        return {}
      } }
      const result = await sendRepayment(client, provider, 'eoa', user, 1, step, () => {}, () => {})
      if (!Array.isArray(result)) throw Error('Expected separate EOA transactions')
      const [reset, grant, pay, revoke] = result
      if (reset.kind !== 'approve' || grant.kind !== 'approve' || pay.kind !== 'call' || revoke.kind !== 'approve') throw Error()
      expect(await allowance()).toBe(cap)
      for (const approval of [reset, grant]) {
        if (approval === grant) await preflight(client, user, grant, pay)
        await approval.beforeSign!()
        await send(token, approveData(approval))
        expect(await allowance()).toBe(approval === reset ? 0n : cap)
      }
      const tx = { to: pay.call.address, data: encodeFunctionData(pay.call), ...gas }
      await client.call({ account: user, ...tx })
      await branch(async () => {
        await approve(cap + 1n)
        await expect(pay.beforeSign!()).rejects.toThrow(/allowance changed/)
      })
      await pay.beforeSign!()
      const nonce = await client.getTransactionCount({ address: user })
      if (byShares) await branch(async () => {
        // A separate new loan adds shares outside the signed position. Detect
        // it before signing or, if mined later, avoid reporting debt-free.
        const signed = await wallet.signTransaction({ ...tx, nonce: nonce + 1 })
        await setup('borrow', amount)
        await expect(pay.beforeSign!()).rejects.toThrow()
        await next()
        const receipt = await mined(await client.sendRawTransaction({ serializedTransaction: signed }))
        expect((await read()).debt).toBeGreaterThan(0n)
        await expect(pay.verify!(receipt)).rejects.toThrow(/debt remains/)
      })
      // Share repayments bind the full confirmed share count. Raise its price
      // through interest. For live Max sentinels add principal before inclusion.
      const serializedTransaction = await wallet.signTransaction({ ...tx, nonce: byShares ? nonce : nonce + 1 })
      await branch(async () => {
        if (byShares) {
          time += (protocol === 'lista' ? 10n : 90n) * 86400n
          await rpc('evm_mine', Number(time))
        } else {
          await setup('borrow', scenario === 'eulerDust' ? 1000n : 1000000n)
          await expect(pay.beforeSign!()).rejects.toThrow()
        }
        const before = await balance(token)
        await next()
        const failed = await mined(await client.sendRawTransaction({ serializedTransaction }), 'reverted')
        expect(failed.logs).toHaveLength(0)
        expect(await balance(token)).toBe(before)
        expect(await allowance()).toBe(cap)
        // Prove the payment needed more than K and the revert wasn't unrelated.
        await approve(cap * 2n)
        const control = await send(tx.to, tx.data)
        const cost = transfers(control, token, user)
        expect(cost).toBeGreaterThan(cap)
        console.log(protocol, { cap, cost, reverted: failed.transactionHash })
      })
      await pay.beforeSign!()
      const receipt = await send(tx.to, tx.data)
      if (byShares) await expect(pay.verify!(receipt)).resolves.toMatch(/fully repaid/i)
      const paid = transfers(receipt, token, user)
      expect(paid).toBeGreaterThan(0n)
      expect(paid).toBeLessThanOrEqual(cap)
      expect((await read()).debt).toBe(0n)
      expect(await allowance()).toBe(cap - paid)
      await send(token, approveData(revoke))
      expect(await allowance()).toBe(0n)
      console.log(protocol, { paid, success: receipt.transactionHash })
    }) } finally { clock.mockRestore() }
  }, 600000)
