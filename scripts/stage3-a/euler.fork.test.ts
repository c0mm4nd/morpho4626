import { writeFileSync } from 'node:fs'
import { expect, it, vi } from 'vitest'
import { createPublicClient, createWalletClient, encodeFunctionData, erc20Abi, http, maxUint256, parseAbi, formatUnits, toHex, type Address, type Hex, type RpcTransactionReceipt } from 'viem'
import { generatePrivateKey, privateKeyToAccount } from 'viem/accounts'
import { mainnet } from 'viem/chains'
import { readEuler } from '../../app/lib/lending/euler'
import type { LendingRow } from '../../app/lib/protocols/types'
import { eulerPreview } from '../../app/components/leverage/eulerPreview'
import { batchData, implementation, type Batch } from '../atomicWallet'
import { sendRepayment, type Provider } from '../../app/lib/tx/atomic'
import { activeOperators, revokeOperator } from '../../app/lib/leverage/euler/operators'
import { verifyEuler } from '../../app/lib/leverage/euler/receipt'
import { buildEuler } from '../../app/lib/leverage/euler/plan'
import { abi, cv, dv, evc, item, usdc, pair, pairOut, pairIn, verifier, weth, type Request } from '../../app/lib/leverage/euler/route'
import { readState } from '../../app/lib/leverage/euler/state'
import { checkRefresh, guardedExecution } from '../../app/lib/leverage/execution'
import { subAccount } from '../../app/lib/vault/earnActions'

it.skipIf(process.env.OSAKA_EULER !== '1')('executes the product plans on a clean local Osaka fork', async () => {
  const transport = http('http://127.0.0.1:19943', { retryCount: 0, timeout: 180000 })
  const client = createPublicClient({ chain: mainnet, transport, cacheTime: 0 })
  const rpc = (method: string, ...params: unknown[]) => client.transport.request({ method, params })
  const node = await rpc('anvil_nodeInfo') as { hardFork: string; forkConfig: { forkBlockNumber: number } }
  expect(node.hardFork).toBe('Osaka')
  expect(node.forkConfig.forkBlockNumber).toBe(26717329)
  expect(await client.getBlockNumber()).toBe(26717329n)
  expect(await client.getChainId()).toBe(1)
  const account = privateKeyToAccount(generatePrivateKey())
  const user = account.address, sub = subAccount(user, 1)
  const wallet = createWalletClient({ chain: mainnet, transport, account })
  const root = await rpc('evm_snapshot')
  let time = (await client.getBlock()).timestamp
  const now = vi.spyOn(Date, 'now').mockImplementation(() => Number(time) * 1000)
  const history: unknown[] = []
  const record = (step: string, details: unknown) => {
    console.log(step)
    history.push({ step, details })
  }
  const send = async (step: string, to: Address, data: Hex, value = 0n, revert = false) => {
    time = (await client.getBlock()).timestamp + 1n
    await rpc('evm_setNextBlockTimestamp', Number(time))
    const hash = await wallet.sendTransaction({ to, data, value, gas: 10000000n, maxFeePerGas: 50000000000n, maxPriorityFeePerGas: 1000000000n })
    const receipt = await client.waitForTransactionReceipt({ hash, pollingInterval: 100 })
    const { status, blockNumber, logs } = receipt
    record(step, { hash, status, blockNumber, logs: logs.map(l => [l.address, ...l.topics, l.data]) })
    expect(status).toBe(revert ? 'reverted' : 'success')
    return receipt
  }
  const state = async () => readState(client, await client.getBlockNumber(), user, sub)
  const open: Request = { user, direction: 'open', subId: 1, minutes: 10, seed: 200000000000000000n,
    principal: 60000000n, sell: 0n, repayCap: 0n, limits: {} }
  const partial: Request = { ...open, seed: 0n, principal: 0n, direction: 'partial', sell: 10000000000000000n, repayCap: 15000000n }
  const exit: Request = { ...partial, direction: 'exit', sell: 0n, repayCap: 0n }
  try {
    record('fork', { user, sub, block: (await client.getBlock()).hash })
    await rpc('anvil_setBalance', user, toHex(10n ** 19n))
    await send('wrap', weth, '0x', open.seed)
    record('initial', await state())
    const low = await buildEuler(client, { ...open, principal: 1490000000n })
    expect(low.worst.health).toBeLessThan(105n * 10n ** 16n)
    const risk = { plan: low, rebuild: async () => low, verify: async () => '' }
    expect(guardedExecution(risk)).toHaveLength(0)
    expect(guardedExecution(risk, low.worst.health)).toHaveLength(1)
    record('low HF requires consent', low.worst)
    for (const limits of [{ minHealthAfter: low.worst.health + 1n }, { maxLtvAfter: low.worst.ltv - 1n }]) {
      await expect(buildEuler(client, { ...open, principal: 1490000000n, limits })).rejects.toThrow(/risk limits/)
      record('limit rejected', limits)
    }
    const branch = async (fn: () => Promise<void>) => {
      const snap = await rpc('evm_snapshot')
      try { await fn() } finally {
        expect(await rpc('evm_revert', snap)).toBe(true)
        time = (await client.getBlock()).timestamp
      }
    }
    await branch(async () => {
      await send('donation', weth, encodeFunctionData({ abi: erc20Abi, functionName: 'transfer', args: [verifier, 1n] }))
      await expect(buildEuler(client, open)).rejects.toThrow(/transit balance/)
      record('historical balance rejected', 1n)
    })
    await branch(async () => {
      const spy = vi.spyOn(client, 'simulateCalls').mockRejectedValue({ code: -32601 })
      const preview = await buildEuler(client, open)
      expect(preview.funded).toBe(false)
      await send('existing exact allowance', weth, encodeFunctionData({ abi: erc20Abi, functionName: 'approve', args: [cv, open.seed] }))
      const funded = await buildEuler(client, open, preview)
      checkRefresh(preview, funded)
      expect(funded.funded).toBe(true)
      record('funded simulation without eth_simulateV1', funded.worst)
      spy.mockRestore()
      await send('revoke', weth, encodeFunctionData({ abi: erc20Abi, functionName: 'approve', args: [cv, 0n] }))
      expect((await state()).approval).toBe(0n)
    })
    const near = await buildEuler(client, { ...open, principal: 1383472836n })
    expect(eulerPreview(near).positions[2].after).toMatch(/^1\.049999/)
    record('directed rounding', eulerPreview(near).positions)
    await expect(buildEuler(client, { ...open, principal: 2000n })).rejects.toThrow(/0.005 USDC/)
    const execute = async (req: Request) => {
      const plan = await buildEuler(client, req)
      const receipt = await send(req.direction, evc, encodeFunctionData(plan.calls[0]))
      record('settlement', await verifyEuler(client, plan, receipt))
    }
    await branch(async () => {
      await send('approve', weth, encodeFunctionData({ abi: erc20Abi, functionName: 'approve', args: [cv, open.seed] }))
      await execute({ ...open, principal: 5000n })
      await execute(exit)
    })
    await branch(async () => {
      await send('approve', weth, encodeFunctionData({ abi: erc20Abi, functionName: 'approve', args: [cv, open.seed] }))
      await execute({ ...open, principal: 10000n })
      const [d, c] = (await state()).reserves
      for (const output of [25n, 50n, 100n]) {
        const tiny = { ...partial, sell: pairIn(output, c, d), repayCap: 20n }
        await expect(buildEuler(client, tiny)).rejects.toThrow(/too small/)
      }
      const warned = await buildEuler(client, { ...partial, sell: pairIn(1500n, c, d), repayCap: 1000n })
      expect(warned.warnings.join()).toContain('0.1%')
      expect(warned.netOutput).toBe(warned.refund + 1000n)
      record('net price', eulerPreview(warned).rows)
    })
    await branch(async () => {
      const operator = privateKeyToAccount(generatePrivateKey()).address
      const grant = (holder: Address) => send('grant operator', evc, encodeFunctionData({
        abi: parseAbi(['function setAccountOperator(address,address,bool)']),
        functionName: 'setAccountOperator', args: [holder, operator, true],
      }))
      const preview = await buildEuler(client, open)
      const unavailable = { ...client, request: async () => { throw Error('RPC log limit') } }
      await expect(buildEuler(unavailable, open, preview)).rejects.toThrow(/Cannot confirm/)
      await grant(subAccount(user, 2))
      await buildEuler(client, open)
      await grant(sub)
      await expect(buildEuler(client, open, preview)).rejects.toThrow(operator)
      const inconsistent = { ...client, request: async (q: { method: string; params: unknown[] }) => {
        const result = await client.request<{ Method: string; Parameters: unknown[]; ReturnType: unknown }>(q)
        if (q.method !== 'eth_getBlockReceipts') return result
        return (result as RpcTransactionReceipt[]).map(r => ({ ...r, logs: r.logs.map(l => ({ ...l,
          topics: l.topics.map(t => t.toLowerCase().endsWith(operator.slice(2).toLowerCase()) ? toHex(BigInt(cv), { size: 32 }) : t),
        })) }))
      } }
      await expect(activeOperators(inconsistent as typeof client, sub, await client.getBlockNumber())).rejects.toThrow(/Cannot confirm/)
      const revoke = revokeOperator(client, sub, operator)
      if (revoke.kind !== 'call') throw Error()
      const receipt = await send('revoke operator', evc, encodeFunctionData(revoke.call))
      record('verified revoke', await revoke.verify!(receipt))
      await buildEuler(client, open)
    })
    const increase = (amount: bigint) => send('additional loan', evc, encodeFunctionData({ abi, functionName: 'batch',
      args: [[item(dv, sub, encodeFunctionData({ abi, functionName: 'borrow', args: [amount, user] }))]] }))
    for (const req of [open, partial, exit]) {
      if (req.direction === 'partial') {
        const [d, c] = (await state()).reserves
        const amount = 5n * 10n ** 16n
        const fund = pairOut(amount, c, d)
        await send('wrap funds', weth, '0x', amount)
        await send('fund pair', weth, encodeFunctionData({ abi: erc20Abi, functionName: 'transfer', args: [pair, amount] }))
        await send('buy USDC', pair, encodeFunctionData({ abi, functionName: 'swap', args: [fund, 0n, user, '0x'] }))
        await send('approve early repayment', usdc, encodeFunctionData({ abi: erc20Abi, functionName: 'approve', args: [dv, fund] }))
      }
      const base = await buildEuler(client, req)
      const rebuild = () => buildEuler(client, req, base)
      record('confirmed', { inputs: base.inputs, quote: base.quote, worst: base.worst })
      const step = guardedExecution({ plan: base, rebuild, verify: receipt => verifyEuler(client, base, receipt) })[0]
      if (step.kind !== 'task') throw Error()
      const steps = await step.run()
      for (const s of steps!) {
        if (s.kind === 'approve') {
          await s.beforeSign!()
          await send('approve', s.token, encodeFunctionData({ abi: erc20Abi, functionName: 'approve', args: [s.spender, s.amount] }))
        } else if (s.kind === 'call') {
          if (req.direction === 'partial') {
            await branch(async () => {
              // Leave a pre-existing balance below the leverage exit minimum.
              await send('reduce to dust', dv, encodeFunctionData({ abi, functionName: 'repay', args: [59998000n, sub] }))
              await expect(buildEuler(client, exit)).rejects.toThrow(/Repay Max/)
              const row = { chainId: 1, key: `euler:1:${dv}` } as LendingRow
              for (const action of ['repay', 'withdrawCollateral'] as const) {
                const market = await readEuler(client, row, user, 1, cv)
                const plan = await market.quote({ action, amount: action === 'repay' ? market.debt : market.deposited, full: true })
                expect(plan.error).toBeUndefined()
                for (const step of plan.steps) {
                  if (step.kind === 'repayAll') {
                    await rpc('anvil_setCode', user, '0xef0100' + implementation.slice(2))
                    let id: Hex
                    const provider: Provider = { request: async ({ method, params }) => {
                      if (method === 'wallet_getCapabilities') return { '0x1': { atomic: { status: 'supported' } } }
                      if (method === 'wallet_sendCalls') {
                        const batch = params[0] as Batch
                        expect(batch.atomicRequired).toBe(true)
                        id = (await send('atomic Max', user, batchData(batch.calls))).transactionHash
                        return { id }
                      }
                      return { id, status: 200, chainId: '0x1', atomic: true, receipts: [{ transactionHash: id }] }
                    } }
                    await sendRepayment(client, provider, 'euler', user, 1, step, () => {}, () => {})
                    expect(await client.readContract({ address: usdc, abi: erc20Abi, functionName: 'allowance', args: [user, dv] })).toBe(0n)
                  } else if (step.kind === 'call') await send(action, step.call.address, encodeFunctionData(step.call))
                }
              }
              expect(await state()).toMatchObject({ debt: 0n, shares: 0n, controllers: [] })
            })
            for (const first of [50000000n, maxUint256]) await branch(async () => {
              await s.beforeSign!()
              const nonce = await client.getTransactionCount({ address: user })
              const serializedTransaction = await wallet.signTransaction({ to: evc, data: encodeFunctionData(s.call),
                gas: 10000000n, nonce: nonce + 1, maxFeePerGas: 50000000000n, maxPriorityFeePerGas: 1000000000n })
              await send('early repayment', dv, encodeFunctionData({ abi, functionName: 'repay', args: [first, sub] }))
              const before = await state()
              await rpc('evm_setNextBlockTimestamp', Number(++time))
              const hash = await client.sendRawTransaction({ serializedTransaction })
              const receipt = await client.waitForTransactionReceipt({ hash })
              const after = await state()
              expect(after.debt).toBe(0n)
              expect(after.controllers).toEqual([dv])
              expect(after.shares).toBeGreaterThan(0n)
              const text = await s.verify!(receipt)
              expect(text).toContain(`Wallet refund ${formatUnits(after.walletD - before.walletD, 6)} USDC`)
              expect(text).toContain(first === maxUint256 ? 'Repaid 0 USDC' : 'Repaid 10.')
              expect(text).toContain('Full exit')
              record('capped partial', { hash, text, after, logs: receipt.logs })
              await execute(exit)
            })
          }
          if (req.direction === 'exit') {
            await branch(async () => {
              await increase(1n)
              await expect(s.beforeSign!()).rejects.toThrow(/principal changed/)
              record('pre-sign change rejected', await state())
            })
            await branch(async () => {
              const simulate = client.simulateContract.bind(client)
              const spy = vi.spyOn(client, 'simulateContract').mockImplementationOnce(async args => {
                const result = await simulate(args)
                await increase(1n)
                return result
              })
              try { await expect(s.beforeSign!()).rejects.toThrow(/Block changed/) } finally { spy.mockRestore() }
              record('during quote change rejected', await state())
            })
            await branch(async () => {
              await rpc('evm_mine', Number(time + 12n))
              time = (await client.getBlock()).timestamp
              checkRefresh(base, await rebuild())
              record('index only', await state())
            })
            for (const extra of [1000000n, 1n]) await branch(async () => {
              await s.beforeSign!()
              // Actually sign the frozen exit at n+1, then insert a borrow at n.
              const nonce = await client.getTransactionCount({ address: user })
              const serializedTransaction = await wallet.signTransaction({ to: evc, data: encodeFunctionData(s.call),
                gas: 10000000n, nonce: nonce + 1, maxFeePerGas: 50000000000n, maxPriorityFeePerGas: 1000000000n })
              await increase(extra)
              const before = await state()
              await rpc('evm_setNextBlockTimestamp', Number(++time))
              const hash = await client.sendRawTransaction({ serializedTransaction })
              const receipt = await client.waitForTransactionReceipt({ hash })
              const after = await state()
              record('signed exit after additional loan', { extra, before, after, hash, status: receipt.status,
                logs: receipt.logs.map(l => [l.address, ...l.topics, l.data]) })
              if (extra > 1n) {
                expect(receipt.status).toBe('reverted')
                expect(receipt.logs).toHaveLength(0)
                for (const key of ['shares', 'walletC', 'walletD', 'controllers', 'collaterals', 'approval'] as const) {
                  expect(after[key]).toEqual(before[key])
                }
              } else {
                expect(receipt.status).toBe('success')
                expect(after.debt).toBe(0n)
                expect(after.shares).toBe(0n)
                record('verified after change', await s.verify!(receipt))
              }
            })
          }
          await s.beforeSign!()
          const receipt = await send(req.direction, s.call.address, encodeFunctionData(s.call))
          record('verified', await s.verify!(receipt))
          const after = await state()
          record('after', after)
          expect(after.approval).toBe(0n)
          expect(after.debt === 0n).toBe(req.direction === 'exit')
        }
      }
    }
    writeFileSync('/tmp/euler-osaka.jsonl', history.map(row =>
      JSON.stringify(row, (_, v) => typeof v === 'bigint' ? String(v) : v)).join('\n') + '\n')
  } finally {
    now.mockRestore()
    expect(await rpc('evm_revert', root)).toBe(true)
  }
}, 600000)
