import { writeFileSync } from 'node:fs'
import { expect, it, vi } from 'vitest'
import { createPublicClient, createWalletClient, encodeAbiParameters, encodeFunctionData, erc20Abi, http, keccak256,
  parseAbi, parseAbiParameters, toHex, type Address, type Hex } from 'viem'
import { generatePrivateKey, privateKeyToAccount } from 'viem/accounts'
import { mainnet } from 'viem/chains'
import { buildPool } from '../../app/lib/leverage/pool/plan'
import { poolExecution } from '../../app/lib/leverage/pool/execute'
import { verifyPool } from '../../app/lib/leverage/pool/receipt'
import { adapter, ga, markets, usdc, weth, type PoolRequest } from '../../app/lib/leverage/pool/route'
import { probes, readPair } from '../../app/lib/leverage/pool/state'
import { poolWrites } from '../../app/lib/pool/actions'
import type { Provider } from '../../app/lib/leverage/capabilities'

const implementation = '0x63c0c19a282a1B52b07dD5a65b58948A07DAE32B'
const gas = { gas: 11000000n, maxFeePerGas: 50000000000n, maxPriorityFeePerGas: 1000000000n }
type Batch = { calls: { to: Address; data: Hex; value: Hex }[]; atomicRequired: boolean; from: Address; chainId: Hex }
function batchData(calls: Batch['calls']) {
  return encodeFunctionData({ abi: parseAbi(['function execute(bytes32,bytes)']), functionName: 'execute', args: [
    ('0x01' + '00'.repeat(31)) as Hex, encodeAbiParameters(parseAbiParameters('(address,uint256,bytes)[]'),
      [calls.map(c => [c.to, BigInt(c.value), c.data] as const)]),
  ] })
}

it.skipIf(process.env.OSAKA_POOL !== '1')('settles Core and Spark leverage using local EIP-5792 and EOA wallets', async () => {
  const transport = http('http://127.0.0.1:19953', { retryCount: 0, timeout: 180000 })
  const client = createPublicClient({ chain: mainnet, transport, cacheTime: 0 })
  const rpc = (method: string, ...params: unknown[]) => client.transport.request({ method, params })
  const node = await rpc('anvil_nodeInfo') as { hardFork: string; forkConfig: { forkBlockNumber: number } }
  expect(node.hardFork).toBe('Osaka')
  expect(node.forkConfig.forkBlockNumber).toBe(26717329)
  expect(await client.getBlockNumber()).toBe(26717329n)
  expect(await client.getChainId()).toBe(1)
  const block = await client.getBlock()
  const root = await rpc('evm_snapshot')
  let time = block.timestamp
  const now = vi.spyOn(Date, 'now').mockImplementation(() => Number(time) * 1000)
  const history: unknown[] = [{ hash: block.hash, block: block.number, hardfork: node.hardFork }]
  const record = (step: string, details: unknown) => {
    console.log(step)
    history.push({ step, details })
  }
  const branch = async (fn: () => Promise<void>) => {
    const id = await rpc('evm_snapshot')
    try { await fn() } finally {
      expect(await rpc('evm_revert', id)).toBe(true)
      time = (await client.getBlock()).timestamp
    }
  }
  try {
    for (const [protocol, atomic] of [['aave', true], ['spark', true], ['aave', false]] as const) await branch(async () => {
      const account = privateKeyToAccount(generatePrivateKey())
      const user = account.address, pool = markets[protocol].pool
      const wallet = createWalletClient({ account, chain: mainnet, transport })
      const open: PoolRequest = { protocol, atomic, user, direction: 'open', seed: 200000000000000000n,
        principal: 60000000n, repayCap: 0n, sell: 0n, minutes: 15, slippageBps: 30n, limits: {} }
      const partial: PoolRequest = { ...open, direction: 'partial', seed: 0n, principal: 0n, repayCap: 15000000n, sell: 10009740109662485n }
      const exit: PoolRequest = { ...partial, direction: 'exit', sell: 0n, repayCap: 0n }
      const state = async () => {
        const { c, d, currentGrants } = await readPair(client, await client.getBlockNumber(), exit)
        return { walletC: c.wallet, walletD: d.wallet, supply: c.scaledSupply, debt: d.scaledDebt, collateral: c.reserve.supplied,
          owed: d.reserve.debt, health: c.health, currentGrants }
      }
      const next = async () => { await rpc('evm_setNextBlockTimestamp', Number(++time)) }
      async function mined(hash: Hex, revert = false) {
        const r = await client.waitForTransactionReceipt({ hash, pollingInterval: 100 })
        record(r.status, { hash, block: r.blockNumber, logs: r.logs.map(l => [l.address, ...l.topics, l.data]) })
        expect(r.status).toBe(revert ? 'reverted' : 'success')
        return r
      }
      async function send(to: Address, data: Hex, value = 0n) {
        await next()
        return mined(await wallet.sendTransaction({ to, data, ...gas, value }))
      }
      const increase = (amount: bigint) => send(pool, encodeFunctionData({ abi: poolWrites, functionName: 'borrow', args: [usdc, amount, 2n, 0, user] }))
      record('wallet', { protocol, user, atomic })
      await rpc('anvil_setBalance', user, toHex(10n ** 19n))
      if (atomic) {
        expect(keccak256((await client.getCode({ address: implementation }))!)).toBe('0x0b77e469f5603ed1e9ff0e7ee56238b61a8cf7cb3185b33e53e2eeaad50109ab')
        await next()
        await mined(await wallet.sendTransaction({ to: user, data: batchData([]), ...gas,
          authorizationList: [await wallet.signAuthorization({ contractAddress: implementation, executor: 'self' })] }))
      }
      await send(weth, '0x', 2n * open.seed)
      const approve = (token: Address, spender: Address, amount: bigint) => send(token,
        encodeFunctionData({ abi: erc20Abi, functionName: 'approve', args: [spender, amount] }))
      if (!atomic) {
        expect(await client.getCode({ address: user })).toBeUndefined()
        await approve(weth, pool, open.seed)
        await send(pool, encodeFunctionData({ abi: poolWrites, functionName: 'supply', args: [weth, open.seed, user, 0] }))
        await increase(open.principal)
      }
      let last: Hex
      const provider: Provider = { request: async ({ method, params }) => {
        if (method === 'wallet_getCapabilities') return { '0x1': { atomic: { status: atomic ? 'supported' : 'unsupported' } } }
        if (method === 'wallet_sendCalls') {
          const batch = params[0] as Batch
          expect(batch).toMatchObject({ atomicRequired: true, from: user, chainId: '0x1' })
          expect(atomic).toBe(true)
          const r = await send(user, batchData(batch.calls))
          last = r.transactionHash
          return { id: last }
        }
        expect(method).toBe('wallet_getCallsStatus')
        return { id: last, status: 200, chainId: '0x1', atomic: true, receipts: [{ transactionHash: last }] }
      } }
      if (protocol === 'aave' && atomic) await branch(async () => {
        await approve(weth, pool, open.seed)
        await send(pool, encodeFunctionData({ abi: poolWrites, functionName: 'supply', args: [weth, open.seed, user, 0] }))
        await increase(252000000n)
        const low = { ...partial, sell: 1000000000000000n, repayCap: 1550000n }
        const plan = await buildPool(client, low)
        expect(plan.worst.health).toBeLessThan(105n * 10n ** 16n)
        const execution = { protocol: 'pool' as const, plan, provider: async () => provider,
          rebuild: () => buildPool(client, low, plan), verify: verifyPool.bind(null, client, plan) }
        expect(poolExecution(execution)).toHaveLength(0)
        expect(poolExecution(execution, plan.worst.health)).toHaveLength(1)
        record('low HF requires confirmation', plan.worst)
      })
      const add = { ...open, seed: 0n, principal: 2000000n }
      for (const req of atomic ? [open, add, partial, exit] : [partial]) {
        const plan = await buildPool(client, req)
        record('preview', { protocol, atomic, inputs: plan.inputs, quote: plan.quote, before: plan.before, worst: plan.worst,
          grants: plan.currentGrants, cost: plan.costBps, rate: plan.rate })
        const execution = { protocol: 'pool' as const, plan, provider: async () => provider,
          rebuild: () => buildPool(client, req, plan), verify: verifyPool.bind(null, client, plan) }
        const permissionAudit = async () => {
          const { cleanup, grants } = probes(req)
          const reads = await client.multicall({ contracts: [...grants, ...cleanup], allowFailure: false })
          expect(reads.every(value => value === 0n)).toBe(true)
          record('allowances, transit and delegation', reads)
        }
        if (req.direction === 'partial') {
          const { health, ltv } = plan.worst
          const limits = { minHealthAfter: health, maxLtvAfter: ltv }
          expect((await buildPool(client, { ...req, limits })).worst).toEqual(plan.worst)
          for (const limit of [{ minHealthAfter: health + 1n }, { maxLtvAfter: ltv - 1n }]) {
            await expect(buildPool(client, { ...req, limits: limit })).rejects.toThrow(/risk limits/)
          }
          record('HF and LTV equality accepted, one unit stricter rejected', limits)
          await branch(async () => {
            await increase(1n)
            await expect(execution.rebuild()).rejects.toThrow(/Position changed/)
            record('one unit before signing rejected', await state())
          })
          await branch(async () => {
            const simulate = client.simulateCalls.bind(client)
            const spy = vi.spyOn(client, 'simulateCalls').mockImplementationOnce(async args => {
              const result = await simulate(args)
              await increase(1000000n)
              return result
            })
            try { await expect(execution.rebuild()).rejects.toThrow(/block changed/) } finally { spy.mockRestore() }
            record('during simulation rejected', await state())
          })
          if (!atomic) await branch(async () => {
            await send(weth, encodeFunctionData({ abi: erc20Abi, functionName: 'transfer', args: [adapter, 1n] }))
            await expect(execution.rebuild()).rejects.toThrow(/allowance|transit/)
            record('adapter donation rejected', adapter)
          })
        }
        if (req.direction === 'exit') {
          await branch(async () => {
            await rpc('evm_mine', Number(time + 12n))
            time += 12n
            record('index accrual', (await execution.rebuild()).before)
          })
          const nonce = await client.getTransactionCount({ address: user })
          const calls = plan.calls.map(c => ({ to: c.address, data: encodeFunctionData(c), value: toHex(0n) }))
          const serializedTransaction = await wallet.signTransaction({ to: user, data: batchData(calls), ...gas, nonce: nonce + 1 })
          for (const extra of [1n, 1000000n]) await branch(async () => {
            await increase(extra)
            const before = await state()
            await expect(execution.rebuild()).rejects.toThrow(/Position changed/)
            await next()
            const receipt = await mined(await client.sendRawTransaction({ serializedTransaction }), extra > 1n)
            const after = await state()
            record('signed exit after new principal', { extra, before, after, hash: receipt.transactionHash, status: receipt.status })
            if (extra > 1n) {
              expect(receipt.logs).toHaveLength(0)
              for (const key of ['walletC', 'walletD', 'supply', 'debt', 'currentGrants'] as const) expect(after[key]).toEqual(before[key])
            } else {
              expect(after.debt).toBe(0n)
              expect(after.supply).toBe(0n)
              record('verified old exit', await execution.verify(receipt))
            }
            await permissionAudit()
          })
        }
        const steps = poolExecution(execution)
        expect(steps.length).toBe(1)
        for (const s of steps) {
          if (s.kind === 'atomic') {
            const hash = await s.send(() => {}, () => {})
            record('verified', await s.verify(await client.getTransactionReceipt({ hash })))
          } else if (s.kind === 'task') {
            for (const step of (await s.run())!) {
              if (step.kind === 'approve') {
                await step.beforeSign!(0n)
                await approve(step.token, step.spender, step.amount)
                expect((await state()).currentGrants).toEqual([req.sell])
              } else if (step.kind === 'call') {
                await branch(async () => {
                  await increase(1n)
                  await expect(step.beforeSign!()).rejects.toThrow(/Position changed/)
                  await approve(markets.aave.aToken, ga, 0n)
                  await permissionAudit()
                  record('cancel after approval, revoke', await state())
                })
                await step.beforeSign!()
                const nonce = await client.getTransactionCount({ address: user })
                const serializedTransaction = await wallet.signTransaction({ to: step.call.address, data: encodeFunctionData(step.call), ...gas, nonce: nonce + 1 })
                for (const extra of [1n, 1000000n]) await branch(async () => {
                  await increase(extra)
                  const before = await state()
                  await next()
                  const r = await mined(await client.sendRawTransaction({ serializedTransaction }))
                  const after = await state()
                  await expect(step.verify!(r)).rejects.toThrow(/Unexpected remaining/)
                  expect(after.debt).toBeGreaterThan(0n)
                  expect(after.debt).toBeLessThan(before.debt)
                  await permissionAudit()
                  record('signed EOA partial after new principal, position mismatch detected', { before, after, extra })
                })
                await step.beforeSign!()
                record('verified', await step.verify!(await send(step.call.address, encodeFunctionData(step.call))))
              } else throw Error('Unexpected wallet step')
            }
          } else throw Error('Unexpected batch')
        }
        const after = await state()
        record('settled', after)
        await permissionAudit()
        expect(after.currentGrants.every(a => !a)).toBe(true)
        expect(!after.debt && !after.supply).toBe(req.direction === 'exit')
      }
    })
    writeFileSync('/tmp/pool-osaka.jsonl', history.map(o => JSON.stringify(o, (_, v) => typeof v === 'bigint' ? String(v) : v)).join('\n') + '\n')
  } finally {
    now.mockRestore()
    expect(await rpc('evm_revert', root)).toBe(true)
  }
}, 600000)
