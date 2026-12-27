// Offline audit of the checked-in JSONL evidence, or of a directory printed by run.sh.
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { join } from 'node:path'

const dir = process.argv[2] ?? fileURLToPath(new URL('./records/', import.meta.url))
let success = 0
let reverted = 0
const zeros = (xs) => assert(xs.every((x) => BigInt(x) === 0n))
for (const name of ['aave', 'spark', 'spark-credit', 'flash', 'fluid', 'lista', 'euler', 'swapper']) {
  const rows = readFileSync(join(dir, name + '.jsonl'), 'utf8')
    .trim()
    .split('\n')
    .map((s) => JSON.parse(s))
  const state = (stage) => rows.find((r) => r.stage === stage)
  const tx = (step) => rows.find((r) => r.step === step && r.status === 'success')
  const events = (step, label) => tx(step).events.filter((e) => e[1] === label)
  const lista = name === 'lista'
  const euler = name === 'euler' || name === 'swapper'
  assert.equal(rows[0].name, name)
  assert.equal(rows[0].hardfork, 'Osaka')
  assert.equal(rows[0].chain, lista ? 56 : 1)
  assert(rows.at(-1).assertionsPassed)
  assert.equal(rows.filter((r) => r.status === 'reverted').length, euler ? 1 : 2)
  for (const r of rows) {
    if (r.status === 'success') success++
    if (r.status === 'reverted') {
      assert.deepEqual(r.events, [])
      assert(rows.some((x) => x.step === r.step && x.failedAt && x.reason))
      reverted++
    }
    if (r.stage) {
      zeros(r.grants)
      zeros(r.transit)
      assert(!r.operators?.some(Boolean))
    }
    if (r.permissions) zeros([r.credits, ...r.permissions, ...r.balances])
  }
  const partial = name === 'flash' ? 'flash partial' : 'partial'
  const amount = lista ? 80n * 10n ** 18n : 60_000_000n
  const principal = events('open', name === 'fluid' ? 'LogOperate' : 'Borrow')[0]
  const borrowIndex = euler ? 3 : name === 'fluid' ? 5 : 6
  assert.equal(BigInt(principal[borrowIndex]), amount)
  for (const step of [partial, 'exit']) {
    const event = events(step, name === 'fluid' ? 'LogOperate' : 'Repay').at(-1)
    const actual = name === 'fluid' ? -BigInt(event[5]) : BigInt(event[euler ? 3 : 5])
    const recorded = rows.find((r) => r.step === (step === partial ? 'partial' : step) && r.paid)
    assert.equal(actual, BigInt(recorded.paid))
    if (step === partial) assert.equal(actual, amount / 4n)
    else
      assert(
        actual <= BigInt(rows.find((r) => r.full)?.cost ?? (BigInt(state('partial').debt) * 1001n) / 1000n),
      )
  }
  if (name === 'flash') assert.equal(events(partial, 'FlashLoan')[0].at(-1), '15000000')
  if (name === 'flash' || name === 'spark-credit') {
    const grants = events('open', 'BorrowAllowanceDelegated')
    assert.equal(grants[0].at(-1), amount.toString())
    assert.equal(grants.at(-1).at(-1), '0')
  }
  const end = state('exit')
  zeros([end.col, end.debt, end.shares ?? 0, end.scaledDebt ?? 0, end.scaledCol ?? 0])
  if (euler) assert.deepEqual(end.controllers, [])
  if (name === 'euler') assert.deepEqual(end.shared, state('initial').shared)
  if (name === 'swapper') assert(end.shared.some((v) => BigInt(v) > 0n))
  if (lista) {
    assert(tx('stale exit'))
    assert(BigInt(state('UNSAFE residual').debt) > 0n)
  }
  console.log(name, 'checked')
}
console.log({ success, reverted })
