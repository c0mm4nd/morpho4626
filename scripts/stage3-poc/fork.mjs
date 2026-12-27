// Local Osaka Anvil only. All deployment sources and market IDs are in STAGE3_LEVERAGE_DESIGN.md.
import assert from 'node:assert/strict'
import {
  createPublicClient,
  createWalletClient,
  http,
  encodeFunctionData,
  parseAbi,
  encodeAbiParameters,
  parseAbiParameters,
  toHex,
  zeroAddress,
  keccak256,
  decodeEventLog,
} from 'viem'
import { generatePrivateKey, privateKeyToAccount } from 'viem/accounts'
import { mainnet, bsc } from 'viem/chains'

export const name = process.argv[2]
assert(['spark-credit', 'flash', 'aave', 'spark', 'lista', 'fluid', 'euler', 'swapper'].includes(name))
export const bnb = name === 'lista'
const chain = bnb ? bsc : mainnet
const port = bnb ? 19932 : 19933
const transport = http('http://127.0.0.1:' + port, { timeout: 240000, retryCount: 0 })
export const client = createPublicClient({ chain, transport, cacheTime: 0 })
export const rpc = (method, ...params) => client.request({ method, params })
const info = await rpc('anvil_nodeInfo')
assert.equal(info.hardFork, 'Osaka')
assert.equal(info.environment.chainId, chain.id)
assert(info.forkConfig.forkBlockNumber)
const base = await client.getBlock({ blockNumber: BigInt(info.forkConfig.forkBlockNumber) })
assert.equal(base.number, await client.getBlockNumber(), 'start from a clean fork')
const snapshot = await rpc('evm_snapshot')
const account = privateKeyToAccount(generatePrivateKey())
const wallet = createWalletClient({ chain, transport, account })
export const user = account.address
const implementation = '0x63c0c19a282a1B52b07dD5a65b58948A07DAE32B'
export const deadline = base.timestamp + 300n
export const encode = (types, args) => encodeAbiParameters(parseAbiParameters(types), args)
export function call(to, sig, ...args) {
  return [to, 0n, encodeFunctionData({ abi: parseAbi(['function ' + sig]), args })]
}
export function read(address, sig, ...args) {
  const abi = parseAbi(['function ' + sig])
  return client.readContract({ address, abi, functionName: abi[0].name, args })
}
export const bal = (token, owner = user) => read(token, 'balanceOf(address) view returns(uint256)', owner)
export const allowance = (t, s, o = user) => read(t, 'allowance(address,address) view returns(uint256)', o, s)
export const approve = (t, s, a) => call(t, 'approve(address,uint256)', s, a)
export const spend = (t, s, a, action) => [approve(t, s, a), action, approve(t, s, 0n)]
export const batch = (calls) =>
  call(user, 'execute(bytes32,bytes)', '0x01' + '00'.repeat(31), encode('(address,uint256,bytes)[]', [calls]))
export const log = (obj) =>
  console.log(JSON.stringify(obj, (_, v) => (typeof v === 'bigint' ? v.toString() : v)))
const erc = parseAbi([
  'event Transfer(address indexed from,address indexed to,uint256 value)',
  'event Approval(address indexed owner,address indexed spender,uint256 value)',
  'event FlashLoan(address indexed caller,address indexed token,uint256 assets)',
  'event BorrowAllowanceDelegated(address indexed fromUser,address indexed toUser,address indexed asset,uint256 amount)',
  'event Supply(address indexed reserve,address user,address indexed onBehalfOf,uint256 amount,uint16 indexed referralCode)',
  'event Borrow(address indexed reserve,address user,address indexed onBehalfOf,uint256 amount,uint8 mode,uint256 rate,uint16 indexed referralCode)',
  'event Repay(address indexed reserve,address indexed user,address indexed repayer,uint256 amount,bool useATokens)',
  'event Withdraw(address indexed reserve,address indexed user,address indexed to,uint256 amount)',
  'event LogOperate(address user,uint256 nftId,int256 collateral,int256 debt,address to)',
  'event Borrow(bytes32 indexed id,address caller,address indexed onBehalf,address indexed receiver,uint256 assets,uint256 shares)',
  'event Repay(bytes32 indexed id,address indexed caller,address indexed onBehalf,uint256 assets,uint256 shares)',
  'event SupplyCollateral(bytes32 indexed id,address indexed caller,address indexed onBehalf,uint256 assets)',
  'event WithdrawCollateral(bytes32 indexed id,address caller,address indexed onBehalf,address indexed receiver,uint256 assets)',
  'event Borrow(address indexed account,uint256 assets)',
  'event Repay(address indexed account,uint256 assets)',
  'event Deposit(address indexed sender,address indexed owner,uint256 assets,uint256 shares)',
  'event Withdraw(address indexed sender,address indexed receiver,address indexed owner,uint256 assets,uint256 shares)',
])
export async function send(step, [to, value, data], auth, expectFail = false) {
  const timestamp = (await client.getBlock()).timestamp + 1n
  await rpc('evm_setNextBlockTimestamp', Number(timestamp))
  const tx = {
    to,
    value,
    data,
    gas: 12_000_000n,
    maxFeePerGas: 50_000_000_000n,
    maxPriorityFeePerGas: 1_000_000_000n,
  }
  if (auth)
    tx.authorizationList = [await wallet.signAuthorization({ contractAddress: auth, executor: 'self' })]
  const hash = await wallet.sendTransaction(tx)
  const { status, blockNumber, logs } = await client.waitForTransactionReceipt({ hash, pollingInterval: 200, timeout: 90000 })
  if (expectFail && status === 'reverted') {
    assert.equal(logs.length, 0)
    const trace = await rpc('debug_traceTransaction', hash, { tracer: 'callTracer' })
    let inner = trace
    while (inner.calls?.some((x) => x.error)) inner = inner.calls.findLast((x) => x.error)
    log({
      step,
      failedAt: inner.to,
      selector: inner.input?.slice(0, 10),
      reason: inner.output ?? inner.error,
    })
  }
  const events = logs.map(({ address, topics, data }) => {
    try {
      const { eventName, args } = decodeEventLog({ abi: erc, topics, data })
      return [address, eventName, ...Object.values(args)]
    } catch {
      return [address, ...topics, data]
    }
  })
  log({ step, hash, status, blockNumber, timestamp, events })
  if (status !== (expectFail ? 'reverted' : 'success')) {
    if (status === 'reverted') {
      const trace = await rpc('debug_traceTransaction', hash, { tracer: 'callTracer' })
      function report(t) {
        if (t.error) console.error(t.to, t.input?.slice(0, 10), t.error, t.output?.slice(0, 250))
        t.calls?.forEach(report)
      }
      report(trace)
    }
    throw Error(step + ' ' + status)
  }
  return logs
}
export async function run(fn) {
  const smart = !['euler', 'swapper'].includes(name)
  try {
    log({
      name,
      user,
      chain: chain.id,
      hardfork: info.hardFork,
      block: base.number,
      hash: base.hash,
      timestamp: base.timestamp,
    })
    await rpc('anvil_setBalance', user, toHex(100n * 10n ** 18n))
    if (smart) {
      const code = await client.getCode({ address: implementation })
      assert(code && code !== '0x')
      log({ implementation, codeHash: keccak256(code) })
      await send('local wallet setup', batch([]), implementation)
      assert.equal(
        await client.getCode({ address: user }),
        '0xef0100' + implementation.slice(2).toLowerCase(),
      )
    }
    await fn()
    if (smart) {
      await send('clear wallet code', [user, 0n, '0x'], zeroAddress)
      assert(!(await client.getCode({ address: user })))
    }
    log({
      assertionsPassed: true,
      unsafeExample: name === 'lista' ? 'stale exit with extra collateral' : undefined,
    })
  } finally {
    assert(await rpc('evm_revert', snapshot))
  }
}
