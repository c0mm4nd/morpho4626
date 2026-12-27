// Wallet-funded single loop. Optional delegated borrowing and Aave flash repayment live in flash.mjs.
import { delegated, audit, flashPartial } from './flash.mjs'
import assert from 'node:assert/strict'
import { zeroAddress, maxUint256, minInt256, parseEther } from 'viem'
import { rpc, run, send, read, call, spend, batch, user, name, bnb, bal, allowance, log } from './fork.mjs'
import { route, router, weth, usdc, wst, btc, usd, wbnb, usdt } from './routes.mjs'

const flash = name === 'flash'
const credit = flash || name === 'spark-credit'
const fluid = name === 'fluid'
const C = bnb ? btc : fluid ? wst : weth
const D = bnb ? usd : usdc
const resolver = '0x6943Ed9E53e3713Bf24a92016984254311772F1A'
const target = {
  lista: '0x8F73b65B4caAf64FBA2aF91cC5D4a2A1318E5D8C',
  fluid: '0x1982cc7b1570c2503282d0a0b41f69b3b28fdcc3',
  aave: '0x87870Bca3F3fD6335C3F4ce8392D69350B4fA4E2',
  spark: '0xC13e21B648A5Ee794902342038FF3aDAB66BE987',
}[flash ? 'aave' : credit ? 'spark' : name]
const marketId = '0x88fc67f80bc90b7f089d186d8fcf2aa05b100f4268c02a5cf0d88e64602f7702'
const tuple = '(address,address,address,address,uint256)'
const seed = parseEther(bnb ? '0.005' : '0.2')
const principal = bnb ? parseEther('80') : 60_000_000n
const repayPart = principal / 4n
let nft = 0n,
  params,
  aToken,
  debtToken
const op = (c, d) => call(target, 'operate(uint256,int256,int256,address)', nft, c, d, user)
const supply = (a) =>
  spend(
    C,
    target,
    a,
    fluid
      ? op(a, 0n)
      : bnb
        ? call(target, 'supplyCollateral(' + tuple + ',uint256,address,bytes)', params, a, user, '0x')
        : call(target, 'supply(address,uint256,address,uint16)', C, a, user, 0),
  )
const borrow = (a) =>
  fluid
    ? op(0n, a)
    : bnb
      ? call(target, 'borrow(' + tuple + ',uint256,uint256,address,address)', params, a, 0n, user, user)
      : call(target, 'borrow(address,uint256,uint256,uint16,address)', D, a, 2n, 0, user)
const withdraw = (a) =>
  fluid
    ? op(-a, 0n)
    : bnb
      ? call(target, 'withdrawCollateral(' + tuple + ',uint256,address,address)', params, a, user, user)
      : call(target, 'withdraw(address,uint256,address)', C, a, user)
function repay(a, full) {
  return spend(
    D,
    target,
    a,
    fluid
      ? op(full ? minInt256 : 0n, full ? minInt256 : -a)
      : bnb
        ? call(
            target,
            'repay(' + tuple + ',uint256,uint256,address,bytes)',
            params,
            full ? 0n : a,
            full?.shares ?? 0n,
            user,
            '0x',
          )
        : call(target, 'repay(address,uint256,uint256,address)', D, full ? maxUint256 : a, 2n, user),
  )
}
async function position() {
  if (fluid) {
    const [id, owner, , , tick, , , , , col, debt] = await read(
      resolver,
      'positionByNftId(uint256) view returns(uint256,address,bool,bool,int256,uint256,uint256,uint256,uint256,uint256,uint256)',
      nft,
    )
    assert.equal(id, nft)
    assert.equal(owner, user)
    // Static prefix from Fluid VaultResolver's VaultEntireData through oraclePriceLiquidate.
    const [, , lt, , , fee, oracle, , price] = await read(
      resolver,
      'getVaultEntireData(address) view returns(bytes32[23],uint16,uint16,uint16,uint16[2],uint16,address,uint256,uint256)',
      target,
    )
    const direct = await read(oracle, 'getExchangeRateLiquidate() view returns(uint256)')
    assert.equal(price, direct)
    assert.equal(fee, 0)
    const raw = await read(resolver, 'getPositionDataRaw(address,uint256) view returns(uint256)', target, nft)
    return {
      nft,
      owner,
      tick,
      raw,
      col,
      debt,
      lt,
      fee,
      oracle,
      price,
      hf: debt ? (col * price * BigInt(lt)) / (debt * 10n ** 13n) : null,
    }
  }
  if (bnb) {
    const [, shares, col] = await read(
      target,
      'position(bytes32,address) view returns(uint256,uint128,uint128)',
      marketId,
      user,
    )
    const [, , a, s] = await read(
      target,
      'market(bytes32) view returns(uint128,uint128,uint128,uint128)',
      marketId,
    )
    const debt = (shares * (a + 1n) + s + 999999n) / (s + 1000000n)
    const price = await read(target, 'getPrice(' + tuple + ') view returns(uint256)', params)
    return { col, shares, debt, price, hf: debt ? (((col * price) / 10n ** 36n) * params[4]) / debt : null }
  }
  const [col, debt, stats, scaledCol, scaledDebt] = await Promise.all([
    bal(aToken),
    bal(debtToken),
    read(
      target,
      'getUserAccountData(address) view returns(uint256,uint256,uint256,uint256,uint256,uint256)',
      user,
    ),
    ...[aToken, debtToken].map((t) => read(t, 'scaledBalanceOf(address) view returns(uint256)', user)),
  ])
  return { col, debt, scaledCol, scaledDebt, hf: stats[5] }
}
async function state(stage) {
  const [p, walletC, walletD, grants, transit] = await Promise.all([
    position(),
    bal(C),
    bal(D),
    Promise.all([C, D].flatMap((t) => [target, router].map((s) => allowance(t, s)))),
    Promise.all([C, D, bnb ? usdt : weth].map((t) => bal(t, router))),
  ])
  if (p.debt) assert(p.hf >= 105n * 10n ** 16n)
  assert(grants.every((x) => !x))
  log({ stage, ...p, walletC, walletD, grants, transit })
  return { ...p, walletC, walletD, transit }
}
async function setup() {
  if (bnb) {
    params = await read(target, 'idToMarketParams(bytes32) view returns' + tuple, marketId)
    assert.equal(params[0], D)
    assert.equal(params[1], C)
    assert.equal(await read(target, 'brokers(bytes32) view returns(address)', marketId), zeroAddress)
    for (const t of [C, D])
      assert.equal(
        await read(target, 'providers(bytes32,address) view returns(address)', marketId, t),
        zeroAddress,
      )
    log({
      marketId,
      params,
      minLoan: await read(target, 'minLoan(' + tuple + ') view returns(uint256)', params),
      flashBlocked: await read(target, 'flashLoanTokenBlacklist(address) view returns(bool)', D),
    })
    const initial = parseEther('2')
    await send('wrap', [wbnb, initial, '0x'])
    await send('buy seed', batch((await route(wbnb, C, initial)).calls))
    assert.equal(await allowance(wbnb, router), 0n)
  } else {
    await send('wrap', [C, parseEther('0.4'), '0x'])
    if (fluid) {
      assert.equal(
        (await read(resolver, 'getVaultAddress(uint256) view returns(address)', 14n)).toLowerCase(),
        target,
      )
      await send('seed NFT', batch(supply(seed)))
      const ids = await read(resolver, 'positionsNftIdOfUser(address) view returns(uint256[])', user)
      assert.equal(ids.length, 1)
      nft = ids[0]
    } else {
      const reserve = (t) =>
        read(
          target,
          'getReserveData(address) view returns(uint256,uint128,uint128,uint128,uint128,uint128,uint40,uint16,address,address,address)',
          t,
        )
      aToken = (await reserve(C))[8]
      debtToken = (await reserve(D))[10]
      log({
        target,
        aToken,
        debtToken,
        premium: await read(target, 'FLASHLOAN_PREMIUM_TOTAL() view returns(uint128)'),
      })
    }
  }
}
await run(async () => {
  await setup()
  const initial = await state('initial')
  assert(initial.transit.every((x) => !x))
  const baseline = credit ? await audit(aToken, debtToken, target) : null
  const buy = await route(D, C, principal)
  log({ principal, seed, min: buy.min, quote: buy.quote, path: buy.path })
  const debtCalls = credit ? delegated(target, debtToken, principal) : [borrow(principal)]
  await send('open', batch([...(fluid ? [] : supply(seed)), ...debtCalls, ...buy.calls, ...supply(buy.min)]))
  let prev = await state('open')
  if (credit) assert.deepEqual(await audit(aToken, debtToken, target), baseline)
  assert(prev.debt >= principal && prev.col > seed)
  assert.equal(prev.walletD, initial.walletD)
  assert.equal(prev.walletC, initial.walletC - (fluid ? 0n : seed) + buy.quote - buy.min)
  assert.deepEqual(prev.transit, initial.transit)
  for (const full of [false, true]) {
    const cost = full ? prev.debt + prev.debt / 1000n : repayPart
    const sell = (buy.quote * cost * 105n) / (100n * principal)
    const out = await route(C, D, sell)
    assert(out.min >= cost)
    const finish = full && !fluid ? [withdraw(bnb ? prev.col - sell : maxUint256)] : []
    const build = (budget) =>
      batch([withdraw(sell), ...out.calls, ...repay(budget, full ? prev : null), ...finish])
    log({ full, cost, sell, path: out.path, min: out.min, quote: out.quote })
    if (full) {
      if (bnb) {
        // Replay the identical full-exit calldata after a position change, on disposable branches.
        const stale = build(cost)
        for (const addCollateral of [false, true]) {
          const snap = await rpc('evm_snapshot')
          await send(
            'position change',
            batch([...(addCollateral ? supply(parseEther('0.001')) : []), borrow(parseEther('16'))]),
          )
          await send('stale exit', stale, null, !addCollateral)
          const staleState = await state(addCollateral ? 'UNSAFE residual' : 'debt-only change reverted')
          assert(staleState.shares && staleState.col)
          assert(await rpc('evm_revert', snap))
        }
      }
      if (!bnb) {
        // Same calldata, larger live obligation. Sufficient wallet assets cannot bypass the cap.
        const stale = build(cost)
        const snap = await rpc('evm_snapshot')
        await send('additional borrow', batch([borrow(1_000_000n)]))
        const changed = await state('additional debt')
        await send('stale exit', stale, null, true)
        const failed = await state('stale rolled back')
        for (const k of ['walletC', 'walletD', 'scaledDebt', 'scaledCol', 'raw'])
          assert.equal(failed[k], changed[k])
        assert(await rpc('evm_revert', snap))
      }
      await send('insufficient approval', build(prev.debt / 2n), null, true)
      const after = await state('rollback')
      for (const key of ['walletC', 'walletD', 'scaledDebt', 'scaledCol', 'shares', 'tick', 'raw', 'transit'])
        assert.deepEqual(after[key], prev[key])
    }
    const step = full ? 'exit' : 'partial'
    if (flash && !full) {
      out.quote = await flashPartial(aToken, sell, cost)
    } else await send(step, build(cost))
    const post = await state(step)
    if (credit) assert.deepEqual(await audit(aToken, debtToken, target), baseline)
    const paid = prev.walletD + out.quote - post.walletD
    log({ step, paid })
    assert.deepEqual(post.transit, initial.transit)
    if (full) {
      assert(paid > 0n && paid <= cost)
      assert(!post.debt && !post.col && !post.shares && !post.scaledDebt && !post.scaledCol)
    } else {
      assert.equal(paid, repayPart)
      assert.equal(post.walletC, prev.walletC)
      assert(post.debt > 0n && post.debt < prev.debt && post.col < prev.col)
    }
    prev = post
  }
})
