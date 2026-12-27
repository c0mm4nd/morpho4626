// Aave Core experiment. Use the official, sender-bound verifier for variable borrowing.
// For partial repayment, only GA1 can pull aWETH, and only inside this wallet batch.
import assert from 'node:assert/strict'
import { zeroAddress, zeroHash, maxUint256, keccak256 } from 'viem'
import { user, send, batch, spend, allowance, call, read, bal, encode, log } from './fork.mjs'
import { route, weth as C, usdc as D } from './routes.mjs'

const bundler = '0x6566194141eefa99Af43Bb5Aa71460Ca2Dc90245'
const ga = '0x4A6c312ec70E8747a587EE860a0353cd42Be0aE0'
const migration = '0xb09e40EbE31b738fbf20289270a397118707D475'
const verifier = '0xB1C777BE7965dCdE810645497CC1e6e5997BD6C5'
const adapter = '0x03b5259Bd204BfD4A616E5B79b0B786d90c6C38f'
const augustus = '0x6A000F20005980200259B80c5102003040001068'
const calls = '(address,bytes,uint256,bool,bytes32)[]'
const entry = ([target, value, data], hash = zeroHash) => [target, data, value, false, hash]
export function delegated(pool, token, amount) {
  const grant = (n) => call(token, 'approveDelegation(address,uint256)', verifier, n)
  return [
    grant(amount),
    call(verifier, 'aaveBorrowForSender(address,address,uint256,address)', pool, D, amount, user),
    grant(0n),
  ]
}
export async function audit(aToken, debtToken, pool) {
  const credits = await read(
    debtToken,
    'borrowAllowance(address,address) view returns(uint256)',
    user,
    verifier,
  )
  const permissions = await Promise.all([
    allowance(aToken, ga),
    allowance(D, pool, migration),
    allowance(C, augustus, adapter),
  ])
  const balances = await Promise.all(
    [bundler, ga, migration, verifier, adapter].flatMap((a) => [C, D, aToken].map((t) => bal(t, a))),
  )
  log({ credits, permissions, balances })
  assert(!credits && !permissions.some(Boolean))
  return balances
}
export async function flashPartial(aToken, sell, amount) {
  // Single-hop Augustus v6.2 encoding from Velora /transactions/1, repriced on fork.
  // WETH > USDC by address, so the forward path has sorted tokens, direction bit 0.
  const pools = encode('address,address,uint256', [D, C, 500n])
  const { quote, min } = await route(C, D, sell)
  assert(min > amount)
  const registry = await read(adapter, 'AUGUSTUS_REGISTRY() view returns(address)')
  assert(await read(registry, 'isValidAugustus(address) view returns(bool)', augustus))
  const payload = call(
    augustus,
    'swapExactAmountInOnUniswapV3((address,address,uint256,uint256,uint256,bytes32,address,bytes),uint256,bytes)',
    [C, D, sell, min, quote, zeroHash, zeroAddress, pools],
    0n,
    '0x',
  )[2]
  assert.equal(payload.slice(0, 10), '0x876a02f6')
  const offsets = [164n, 196n, 228n]
  for (const [i, off] of offsets.entries())
    assert.equal(
      BigInt('0x' + payload.slice(2 + 2 * Number(off), 66 + 2 * Number(off))),
      [sell, min, quote][i],
    )
  const move = (from, t, to, n) => call(from, 'erc20Transfer(address,address,uint256)', t, to, n)
  const data = encode(calls, [
    [
      move(ga, D, migration, amount),
      call(migration, 'aaveV3Repay(address,uint256,uint256,address)', D, amount, 2n, user),
      call(ga, 'erc20TransferFrom(address,address,uint256)', aToken, migration, sell),
      call(migration, 'aaveV3Withdraw(address,uint256,address)', C, maxUint256, adapter),
      call(
        adapter,
        'sell(address,bytes,address,address,bool,(uint256,uint256,uint256),address)',
        augustus,
        payload,
        C,
        D,
        false,
        offsets,
        ga,
      ),
      move(adapter, C, user, maxUint256),
      move(migration, D, user, maxUint256),
    ].map((c) => entry(c)),
  ])
  const flash = entry(call(ga, 'morphoFlashLoan(address,uint256,bytes)', D, amount, data), keccak256(data))
  await send(
    'flash partial',
    batch(
      spend(
        aToken,
        ga,
        sell,
        call(bundler, 'multicall(' + calls + ')', [flash, entry(move(ga, D, user, maxUint256))]),
      ),
    ),
  )
  log({ sell, amount, quote, registry, offsets })
  return quote
}
