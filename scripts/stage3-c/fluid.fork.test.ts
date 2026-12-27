import { writeFileSync } from 'node:fs'
import { expect, it, vi } from 'vitest'
import { createPublicClient, createWalletClient, encodeFunctionData, erc20Abi, erc721Abi, http, minInt256, toHex,
  type Address, type Hex } from 'viem'
import { generatePrivateKey, privateKeyToAccount } from 'viem/accounts'
import { mainnet } from 'viem/chains'
import { fluidNfts, operate } from '../../app/lib/lending/fluid'
import { leverageSteps } from '../../app/lib/leverage/executor'
import { buildFluid } from '../../app/lib/leverage/fluid/plan'
import { verifyFluid } from '../../app/lib/leverage/fluid/receipt'
import { factory, vault, wsteth, type FluidPlan, type FluidRequest } from '../../app/lib/leverage/fluid/route'
import { readTarget } from '../../app/lib/leverage/fluid/state'
import { router, usdc } from '../../app/lib/leverage/pool/route'
import { batchRequest, type Provider } from '../../app/lib/tx/atomic'
import { batchData, implementation, type Batch } from '../atomicWallet'

const gas = { gas: 11000000n, maxFeePerGas: 50000000000n, maxPriorityFeePerGas: 1000000000n }
it.skipIf(process.env.OSAKA_FLUID !== '1')('executes single-round Fluid T1 #14 leverage, partial repayment and full settlement', async () => {
  const transport = http('http://127.0.0.1:19973', { retryCount: 0, timeout: 180000 })
  const client = createPublicClient({ chain: mainnet, transport, cacheTime: 0 })
  const rpc = (method: string, ...params: unknown[]) => client.transport.request({ method, params })
  expect(await rpc('anvil_nodeInfo')).toMatchObject({ hardFork: 'Osaka', forkConfig: { forkBlockNumber: 26717329 } })
  expect(await client.getChainId()).toBe(1)
  const block = await client.getBlock()
  expect(block.number).toBe(26717329n)
  const account = privateKeyToAccount(generatePrivateKey())
  const user = account.address
  const wallet = createWalletClient({ account, chain: mainnet, transport })
  const history: unknown[] = [{ user, block: block.number, hash: block.hash }]
  let time = block.timestamp
  const now = vi.spyOn(Date, 'now').mockImplementation(() => Number(time) * 1000)
  const branch = async (fn: () => Promise<void>) => {
    const id = await rpc('evm_snapshot'), start = time
    try { await fn() } finally {
      expect(await rpc('evm_revert', id)).toBe(true)
      time = start
    }
  }
  const next = () => rpc('evm_setNextBlockTimestamp', Number(++time))
  async function mined(hash: Hex, status = 'success') {
    const r = await client.waitForTransactionReceipt({ hash, pollingInterval: 100 })
    history.push({ hash, block: r.blockNumber, status: r.status, logs: r.logs.map(l => [l.address, ...l.topics, l.data]) })
    expect(r.status, hash).toBe(status)
    return r
  }
  async function send(to: Address, data: Hex, value = 0n) {
    await next()
    return mined(await wallet.sendTransaction({ to, data, value, ...gas }))
  }
  const approve = (token: Address, amount: bigint) => send(token,
    encodeFunctionData({ abi: erc20Abi, functionName: 'approve', args: [vault, amount] }))
  const action = (nft: bigint, col: bigint, debt: bigint) => send(vault,
    encodeFunctionData({ abi: operate, functionName: 'operate', args: [nft, col, debt, user] }))
  try { await branch(async () => {
    await rpc('anvil_setBalance', user, toHex(10n ** 19n))
    await next()
    await mined(await wallet.sendTransaction({ to: user, data: batchData([]), ...gas,
      authorizationList: [await wallet.signAuthorization({ contractAddress: implementation, executor: 'self' })] }))
    await send(wsteth, '0x', 4n * 10n ** 17n)
    const seed = 2n * 10n ** 17n
    await approve(wsteth, seed)
    await action(0n, seed, 0n)
    const [nft] = await fluidNfts(client, 1, user, vault)
    expect(nft).toBeGreaterThan(0n)
    const open: FluidRequest = { user, nft, direction: 'open', principal: 60000000n, seed: 0n, sell: 0n, repayCap: 0n,
      minutes: 15, slippageBps: 30n, limits: {} }
    const partial: FluidRequest = { ...open, direction: 'partial', principal: 0n, sell: 8000000000000000n, repayCap: 15000000n }
    const exit: FluidRequest = { ...open, direction: 'exit', principal: 0n }
    const read = async () => readTarget(client, await client.getBlockNumber(), exit)
    let last: Hex
    const provider: Provider = { request: async ({ method, params }) => {
      if (method === 'wallet_getCapabilities') return { '0x1': { atomic: { status: 'supported' } } }
      if (method === 'wallet_sendCalls') {
        const batch = params[0] as Batch
        expect(batch).toMatchObject({ atomicRequired: true, from: user, chainId: '0x1' })
        last = (await send(user, batchData(batch.calls))).transactionHash
        return { id: last }
      }
      expect(method).toBe('wallet_getCallsStatus')
      return { id: last, status: 200, chainId: '0x1', atomic: true, receipts: [{ transactionHash: last }] }
    } }
    function step(req: FluidRequest, plan: FluidPlan) {
      const [step] = leverageSteps({ protocol: 'fluid', plan, provider: async () => provider,
        rebuild: base => buildFluid(client, req, base), verify: receipt => verifyFluid(client, plan, receipt) })
      if (step?.kind !== 'atomic') throw Error('Expected atomic batch')
      return step
    }
    async function execute(req: FluidRequest, plan: FluidPlan) {
      const batch = step(req, plan)
      const hash = await batch.send(() => {}, () => {})
      const label = await batch.verify(await client.getTransactionReceipt({ hash }))
      const { state, word, currentGrants } = await readTarget(client, await client.getBlockNumber(), req)
      expect(currentGrants).toEqual([0n, 0n])
      history.push({ label, word, debt: state.debt, collateral: state.deposited, currentGrants, inputs: plan.inputs, quote: plan.quote })
      console.log(label)
    }
    const config = async (offset: bigint, width: bigint, value: bigint) => {
      const slot = toHex(1n, { size: 32 })
      const word = BigInt((await client.getStorageAt({ address: vault, slot }))!)
      const changed = (word & ~(((1n << width) - 1n) << offset)) | (value << offset)
      await rpc('anvil_setStorageAt', vault, slot, toHex(changed, { size: 32 }))
    }
    const sign = async (plan: FluidPlan, intervening: number) => wallet.signTransaction({
      to: user, data: batchData(batchRequest(user, 1, plan.calls).params[0].calls), ...gas,
      nonce: await client.getTransactionCount({ address: user }) + intervening,
    })
    const replay = async (signed: Hex, status = 'success') => {
      await next()
      return mined(await client.sendRawTransaction({ serializedTransaction: signed }), status)
    }
    async function debtChanges(req: FluidRequest, plan: FluidPlan) {
      for (const amount of [12000n, 1000000n]) {
        await branch(async () => {
          await action(nft, 0n, amount)
          await expect(step(req, plan).send(() => {}, () => {})).rejects.toThrow(/position changed/)
        })
        await branch(async () => {
          const simulate = client.simulateCalls
          const spy = vi.spyOn(client, 'simulateCalls').mockImplementationOnce(async args => {
            const result = await simulate(args)
            await action(nft, 0n, amount)
            return result
          })
          try { await expect(buildFluid(client, req, plan)).rejects.toThrow(/during pricing/) } finally { spy.mockRestore() }
        })
        if (req.direction !== 'exit') await branch(async () => {
          const signed = await sign(plan, 1)
          await action(nft, 0n, amount)
          const receipt = await replay(signed)
          await expect(verifyFluid(client, plan, receipt)).rejects.toThrow(/Remaining debt .*differs/)
        })
      }
    }
    const initial = await buildFluid(client, open)
    await debtChanges(open, initial)
    await expect(buildFluid(client, { ...open, user: implementation })).rejects.toThrow(/owned|owner/)
    await expect(buildFluid(client, { ...open, principal: 1n })).rejects.toThrow(/0\.000001 USDC.*minimum borrowing/)
    await expect(buildFluid(client, { ...open, principal: initial.minimumBorrowing - 1n })).rejects.toThrow(
      /0\.011889 USDC.*minimum borrowing amount is 0\.01189 USDC.*minimum operation amount is 0\.01 USDC.*Increase/)
    // At this block the first borrow meets the floor, but the second operate still reverts.
    await expect(buildFluid(client, { ...open, principal: initial.minimumBorrowing })).rejects.toThrow(/Simulation failed at operate/)
    const boundaries = async (req: FluidRequest, plan: FluidPlan) => {
      const { health, ltv } = plan.worst
      const limits = { minHealthAfter: health, maxLtvAfter: ltv }
      expect((await buildFluid(client, { ...req, limits })).worst).toEqual(plan.worst)
      await expect(buildFluid(client, { ...req, limits: { minHealthAfter: health + 1n } })).rejects.toThrow(/risk limits/)
      await expect(buildFluid(client, { ...req, limits: { maxLtvAfter: ltv - 1n } })).rejects.toThrow(/risk limits/)
    }
    await boundaries(open, initial)
    for (const [offset, width, value] of [[82n, 10n, 1n], [16n, 16n, 11000n]]) await branch(async () => {
      await config(offset, width, value)
      await expect(step(open, initial).send(() => {}, () => {})).rejects.toThrow(/rate or borrow fee/)
    })
    await branch(async () => {
      await config(82n, 10n, 17n)
      const priced = await buildFluid(client, open)
      expect(priced.fees.borrow).toBeGreaterThan(0n)
      expect(priced.feeBps).toBe(17)
      await execute(open, priced)
    })
    // Change a real storage field between simulation and the final pinned re-read.
    await branch(async () => {
      const simulate = client.simulateCalls
      const spy = vi.spyOn(client, 'simulateCalls').mockImplementationOnce(async args => {
        const result = await simulate(args)
        await config(82n, 10n, 1n)
        return result
      })
      try { await expect(buildFluid(client, open)).rejects.toThrow(/while quoting/) } finally { spy.mockRestore() }
    })
    await branch(async () => {
      await send(wsteth, encodeFunctionData({ abi: erc20Abi, functionName: 'transfer', args: [router, 1n] }))
      await expect(buildFluid(client, open)).rejects.toThrow(/transit balance/)
    })
    await branch(async () => {
      const signed = await sign(initial, 1)
      await send(factory, encodeFunctionData({ abi: erc721Abi, functionName: 'transferFrom', args: [user, implementation, nft] }))
      await expect(buildFluid(client, open, initial)).rejects.toThrow(/owned|owner/)
      expect((await replay(signed, 'reverted')).logs).toHaveLength(0)
    })
    await execute(open, initial)
    // Tighten LT in an isolated snapshot to create an executable low-HF case.
    await branch(async () => {
      await action(nft, 0n, 304000000n)
      await config(42n, 10n, 825n)
      const req = { ...open, principal: 1000000n }
      const plan = await buildFluid(client, req)
      expect(plan.worst.health).toBeGreaterThanOrEqual(10n ** 18n)
      expect(plan.worst.health).toBeLessThan(105n * 10n ** 16n)
      const execution = { protocol: 'fluid' as const, plan, provider: async () => provider,
        rebuild: (base: FluidPlan) => buildFluid(client, req, base), verify: vi.fn() }
      expect(leverageSteps(execution)).toEqual([])
      expect(leverageSteps(execution, plan.worst.health)).toMatchObject([{ kind: 'atomic' }])
    })
    const part = await buildFluid(client, partial)
    await boundaries(partial, part)
    await branch(async () => {
      await config(62n, 10n, 1000n)
      await expect(buildFluid(client, partial)).rejects.toThrow(/withdrawal gap/)
    })
    await debtChanges(partial, part)
    await execute(partial, part)
    const full = await buildFluid(client, exit)
    expect(full.calls.at(-2)?.args).toEqual([nft, minInt256, minInt256, user])
    await debtChanges(exit, full)
    for (const amount of [12000n, 1000000n]) {
      await branch(async () => {
        await approve(usdc, full.budget)
        const confirmed = await buildFluid(client, exit)
        expect(confirmed.currentGrants[1]).toBe(confirmed.budget)
        const signed = await sign(confirmed, 2)
        await action(nft, 0n, amount)
        await approve(usdc, 2n * confirmed.budget)
        const before = await read()
        if (amount === 12000n) {
          const receipt = await replay(signed)
          const label = await verifyFluid(client, confirmed, receipt)
          expect(label).toContain('Remaining debt 0 USDC')
          expect(label).toContain('above the confirmed position')
          expect((await read()).state).toMatchObject({ deposited: 0n, debt: 0n, owner: user })
          history.push({ signedExtra: amount, label, cap: confirmed.budget })
        } else {
          const receipt = await replay(signed, 'reverted')
          expect(receipt.logs).toHaveLength(0)
          const after = await read()
          expect(after.word).toBe(before.word)
          expect(after.state.loan.balance).toBe(before.state.loan.balance)
          expect(after.state.collateral.balance).toBe(before.state.collateral.balance)
          expect(after.currentGrants).toEqual(before.currentGrants)
          history.push({ signedExtra: amount, reverted: receipt.transactionHash, cap: confirmed.budget })
        }
      })
    }
    await branch(async () => {
      const signed = await sign(full, 2)
      await approve(wsteth, 10n ** 16n)
      await action(nft, 10n ** 16n, 0n)
      await expect(buildFluid(client, exit, full)).rejects.toThrow(/position changed/)
      const receipt = await replay(signed)
      expect(await verifyFluid(client, full, receipt)).toContain('extra collateral')
    })
    await execute(exit, full)
    expect((await read()).state).toMatchObject({ owner: user, debt: 0n, deposited: 0n })
  }) } finally {
    now.mockRestore()
    writeFileSync('/tmp/fluid-osaka.jsonl', history.map(r => JSON.stringify(r, (_, v) => typeof v === 'bigint' ? String(v) : v)).join('\n') + '\n')
  }
}, 600000)
