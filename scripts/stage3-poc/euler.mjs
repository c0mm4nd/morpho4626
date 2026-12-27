// EOA (no delegated wallet). Compare a direct v2 pair with the EVK Swapper generic handler.
import assert from 'node:assert/strict'
import { getAddress, maxUint256, zeroAddress, toHex, stringToHex } from 'viem'
import { name, user, read, call, send, run, bal, approve, allowance, log, deadline, encode } from './fork.mjs'
import { weth as C, usdc as D, router, route } from './routes.mjs'

const evc = '0x0C9a3dd6b8F28529d72d7f9cE918D493519EE383'
const cv = '0xD8b27CF359b7D15710a5BE299AF6e7Bf904984C2'
const dv = getAddress('0x797dd80692c3b2dadabce8e30c07fde5307d48a9')
const verifier = '0xB1C777BE7965dCdE810645497CC1e6e5997BD6C5'
const swapper = '0x719F8b330CcA71cb6195D032A43194C7D3F9Fb45'
const factory = '0x5C69bEe701ef814a2B6a3EDD4B1652CB9cc5aA6f'
const sub = getAddress(toHex(BigInt(user) ^ 1n, { size: 20 }))
const viaSwapper = name === 'swapper'
const seed = 200000000000000000n,
  principal = 60000000n
const item = (account, [to, value, data]) => [to, account, value, data]
const self = (fn, v) => item(zeroAddress, call(evc, fn + '(address,address)', sub, v))
const batch = (items) => call(evc, 'batch((address,address,uint256,bytes)[])', items)
const debtCheck = (max) =>
  item(user, call(verifier, 'verifyDebtMax(address,address,uint256,uint256)', dv, sub, max, deadline))
const sweep = (t) => item(user, call(swapper, 'sweep(address,uint256,address)', t, 1n, user))
let pair
async function swap(open, amount) {
  const [from, to] = open ? [D, C] : [C, D]
  const receiver = open ? verifier : viaSwapper ? swapper : dv
  let quote, minimum, calls
  if (viaSwapper) {
    const r = await route(from, to, amount, receiver)
    quote = r.quote
    minimum = r.min
    const args = [
      stringToHex('Generic', { size: 32 }),
      0n,
      sub,
      from,
      to,
      open ? dv : cv,
      sub,
      receiver,
      minimum,
      encode('address,bytes', [router, r.swap[2]]),
    ]
    calls = [
      item(
        user,
        call(
          swapper,
          'swap((bytes32,uint256,address,address,address,address,address,address,uint256,bytes))',
          args,
        ),
      ),
      sweep(from),
    ]
  } else {
    const [d, c] = await read(pair, 'getReserves() view returns(uint112,uint112,uint32)')
    assert.equal(await bal(D, pair), d)
    assert.equal(await bal(C, pair), c)
    const [x, y] = open ? [d, c] : [c, d]
    quote = minimum = (amount * 997n * y) / (x * 1000n + amount * 997n)
    calls = [
      item(
        user,
        call(
          pair,
          'swap(uint256,uint256,address,bytes)',
          open ? 0n : quote,
          open ? quote : 0n,
          receiver,
          '0x',
        ),
      ),
    ]
  }
  log({ open, amount, quote, minimum, receiver })
  if (open)
    calls.push(
      item(
        user,
        call(
          verifier,
          'verifyAmountMinAndDeposit(address,address,uint256,uint256)',
          cv,
          sub,
          minimum,
          deadline,
        ),
      ),
    )
  return { calls, quote, minimum }
}
async function state(stage) {
  const [shares, debt, controllers, walletC, walletD, transit, grants, shared, operators] = await Promise.all(
    [
      bal(cv, sub),
      read(dv, 'debtOf(address) view returns(uint256)', sub),
      read(evc, 'getControllers(address) view returns(address[])', sub),
      bal(C),
      bal(D),
      Promise.all([sub, verifier, swapper, evc, router].flatMap((a) => [bal(C, a), bal(D, a)])),
      Promise.all([allowance(C, cv), allowance(D, dv), allowance(C, cv, verifier)]),
      Promise.all([allowance(C, router, swapper), allowance(D, router, swapper), allowance(D, dv, swapper)]),
      Promise.all(
        [cv, dv, swapper, verifier].map((a) =>
          read(evc, 'isAccountOperatorAuthorized(address,address) view returns(bool)', sub, a),
        ),
      ),
    ],
  )
  const col = await read(cv, 'convertToAssets(uint256) view returns(uint256)', shares)
  const [value, liability] = debt
    ? await read(dv, 'accountLiquidity(address,bool) view returns(uint256,uint256)', sub, true)
    : [0n, 0n]
  const hf = liability ? (value * 10n ** 18n) / liability : null
  if (debt) assert(hf >= 105n * 10n ** 16n)
  log({ stage, shares, col, debt, hf, controllers, walletC, walletD, transit, grants, shared, operators })
  assert(!operators.some(Boolean) && !grants.some(Boolean))
  assert(transit.every((x) => x === 0n))
  assert.equal(await bal(dv, sub), 0n)
  assert.deepEqual(controllers, debt ? [dv] : [])
  return { col, debt, shares, walletD, walletC, shared }
}
await run(async () => {
  pair = await read(factory, 'getPair(address,address) view returns(address)', D, C)
  assert.equal(await read(pair, 'token0() view returns(address)'), D)
  assert.equal(await read(cv, 'asset() view returns(address)'), C)
  assert.equal(await read(dv, 'asset() view returns(address)'), D)
  const dest = viaSwapper ? swapper : pair
  log({ sub, pair, dest })
  await send('wrap', [C, seed, '0x'])
  const start = await state('initial')
  const buy = await swap(true, principal)
  const items = [
    self('enableCollateral', cv),
    self('enableController', dv),
    item(sub, call(dv, 'borrow(uint256,address)', principal, dest)),
    ...buy.calls,
    item(user, call(cv, 'deposit(uint256,address)', seed, sub)),
    debtCheck(principal + 1n),
  ]
  await send('approve seed', approve(C, cv, seed))
  await send('open', batch(items))
  let prev = await state('open')
  assert(prev.col > seed && prev.debt >= principal && !prev.walletC && !prev.walletD)
  for (const full of [false, true]) {
    const step = full ? 'exit' : 'partial'
    const cap = full ? prev.debt + prev.debt / 1000n : principal / 4n
    const sell = (buy.quote * cap * 105n) / (100n * principal)
    const out = await swap(false, sell)
    assert(out.minimum >= cap)
    const reduce = [
      item(sub, call(cv, 'withdraw(uint256,address,address)', sell, dest, sub)),
      ...out.calls,
      ...(viaSwapper
        ? [
            item(
              user,
              call(swapper, 'repay(address,address,uint256,address)', D, dv, full ? maxUint256 : cap, sub),
            ),
            sweep(D),
          ]
        : [
            item(
              user,
              call(
                verifier,
                'verifyAmountMinAndSkim(address,address,uint256,uint256)',
                dv,
                sub,
                out.minimum,
                deadline,
              ),
            ),
            item(sub, call(dv, 'repayWithShares(uint256,address)', cap, sub)),
            item(sub, call(dv, 'redeem(uint256,address,address)', maxUint256, user, sub)),
          ]),
      debtCheck(full ? 0n : prev.debt + prev.debt / 1000n - cap),
    ]
    if (full) {
      await send('unpaid exit', batch([reduce[0], debtCheck(0n)]), null, true)
      const after = await state('rollback')
      assert.equal(after.shares, prev.shares)
      assert.equal(after.walletD, prev.walletD)
      reduce.push(
        item(sub, call(dv, 'disableController()')),
        item(sub, call(cv, 'redeem(uint256,address,address)', maxUint256, user, sub)),
        self('disableCollateral', cv),
      )
    }
    const receipt = await send(step, batch(reduce))
    const event = receipt.find((l) => l.address === dv.toLowerCase() && l.topics[0].startsWith('0x5c16de4f'))
    assert.equal(BigInt(event.topics[1]), BigInt(sub))
    const paid = BigInt(event.data)
    if (!full) assert.equal(paid, cap)
    else assert(paid > 0n && paid <= cap)
    const post = await state(step)
    const cost = prev.walletD + out.quote - post.walletD
    log({ step, paid, cost })
    if (!viaSwapper) assert.deepEqual(post.shared, start.shared)
    if (full) assert(!post.shares && !post.debt && cost > 0n && cost <= cap)
    else
      assert(
        cost >= cap && cost <= cap + 2n && post.debt > 0n && post.debt < prev.debt && post.col < prev.col,
      )
    prev = post
  }
})
