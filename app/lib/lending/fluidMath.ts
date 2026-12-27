import { minInt256 } from 'viem'

// Fluid Vault T1 operate / _addDebtToTickWrite, TickMath and BigMathMinified.
// https://github.com/Instadapp/fluid-contracts-public/tree/404d73f91e6806f881f8dabeb30494f93f9e99b7/contracts
const Q96 = 1n << 96n
const SCALE = 10n ** 26n
const INDEX = 10n ** 12n

// TickMath uses different fixed-point tables in each direction. Replacing these
// with floating-point powers changes the last unit of debt near tick boundaries.
const factors = [
  [0xff9dd7de423466c20352b1246ce4856fn, 100150000000000000000000000n],
  [0xff3bd55f4488ad277531fa1c725a66d0n, 100300225000000000000000000n],
  [0xfe78410fd6498b73cb96a6917f853259n, 100601351350506250000000000n],
  [0xfcf2d9987c9be178ad5bfeffaa123273n, 101206318935480056907421313n],
  [0xf9ef02c4529258b057769680fc6601b3n, 102427189924701091191840928n],
  [0xf402d288133a85a17784a411f7aba082n, 104913292358707887270979600n],
  [0xe895615b5beb6386553757b0352bda90n, 110067989135437147685980801n],
  [0xd34f17a00ffa00a8309940a15930391an, 121149622323187099817270416n],
  [0xae6b7961714e20548d88ea5123f9a0ffn, 146772309890508740607270615n],
  [0x76d6461f27082d74e0feed3b388c0ca1n, 215421109505955298802281577n],
  [0x372a3bfe0745d8b6b19d985d9a8b85bbn, 464062544207767844008185025n],
  [0x0be32cbee48979763cf7247dd7bb539dn, 2153540449365864845468344760n],
  [0x8d4f70c9ff4924dac37612d1e2921en, 46377364670549310883002866649n],
  [0x4e009ae5519380809a02ca7aec77n, 21508599537851153911767490449162n],
  [0x17c45e641b6e95dee056ff10n, 4626198540796508716348404308345255985n],
] as const

function ratioAtTick(tick: bigint) {
  if (tick < -32767n || tick > 32767n) throw new Error('Outside Fluid tick range.')
  let bits = tick < 0n ? -tick : tick
  let factor = 1n << 128n
  for (const [inverse] of factors) {
    if (bits & 1n) factor = factor * inverse >> 128n
    bits >>= 1n
  }
  if (tick < 0n) return factor >> 32n
  return (((1n << 256n) - 1n) / factor + (1n << 32n) - 1n) >> 32n
}

function nextTick(ratio: bigint) {
  if (ratio < 37075072n || ratio > 169307877264527972847801929085841449095838922544595n) {
    throw new Error('Outside Fluid ratio range.')
  }
  const negative = ratio < Q96
  let factor = negative ? Q96 * SCALE / ratio : ratio * SCALE / Q96
  let tick = 0n
  for (let i = factors.length - 1; i >= 0; i--) {
    const power = factors[i]![1]
    if (factor >= power) {
      tick |= 1n << BigInt(i)
      factor = factor * SCALE / power
    }
  }
  // The write uses the returned perfect ratio advanced one tick. The resolver
  // recomputes the ratio from the stored tick, which can differ by a few bits.
  const perfect = negative ? ratio * factor / factors[0][1] : ratio * SCALE / factor
  return { tick: negative ? -tick : tick + 1n, ratio: perfect * 10015n / 10000n }
}

// positionData stores collateral and dust with 56 significant bits, both floored.
function stored(value: bigint) {
  const exponent = BigInt(Math.max(0, value.toString(2).length - 56))
  return (value >> exponent) << exponent
}

export function unpackPosition(word: bigint) {
  const unpack = (field: bigint) => ((field >> 8n) & ((1n << 56n) - 1n)) << (field & 255n)
  const col = word >> 45n
  const collateral = unpack(col)
  const dust = unpack(word >> 109n)
  const magnitude = (word >> 2n) & 0x7ffffn
  const tick = word & 2n ? magnitude : -magnitude
  // Unlike positionByNftId, operate adds one collateral quantum before
  // multiplying and one raw debt unit afterwards, even for exponent zero.
  const gross = word & 1n ? 0n : (ratioAtTick(tick) * (collateral + (1n << (col & 255n))) >> 96n) + 1n
  return { collateral, dust, gross, tick, tickId: (word >> 21n) & 0xffffffn }
}

export type RawPosition = {
  collateralRaw: bigint
  debtRaw: bigint
  supplyIndex: bigint
  borrowIndex: bigint
}

export const fullCost = (p: RawPosition) => p.debtRaw ? p.debtRaw * p.borrowIndex / INDEX + 1n : 0n

function resolvedDebt(col: bigint, net: bigint) {
  if (!net) return { resolved: 0n, next: 0n }
  const adjusted = net * 1000000001n / 1000000000n + 1n
  const { tick, ratio } = nextTick(adjusted * Q96 / col)
  const dust = (ratio * col >> 96n) - adjusted
  if (dust < 0n) throw new Error('Invalid Fluid tick rounding.')
  const r = ratioAtTick(tick), c = stored(col)
  // The next operate reads compressed collateral and dust, and adds one
  // quantum before multiplying. The resolver omits both safety increments.
  const quantum = 1n << BigInt(Math.max(0, col.toString(2).length - 56))
  return { resolved: (r * c >> 96n) - stored(dust), next: (r * (c + quantum) >> 96n) + 1n - stored(dust) }
}

function rawChange(p: RawPosition, delta: bigint) {
  // Signed division truncates toward zero, so +1 also reduces partial payback.
  return delta ? delta * INDEX / p.borrowIndex + 1n : 0n
}

// Bound the higher of the two deployed fee rounding modes, in loan base units.
export function fluidFee(p: RawPosition, principal: bigint, fee: number) {
  const raw = (rawChange(p, principal) * BigInt(fee) + 9999n) / 10000n
  return (raw * p.borrowIndex + INDEX - 1n) / INDEX
}

export function advanceFluid(p: RawPosition, colDelta: bigint, debtDelta: bigint, fee: number,
  feeRounding: 'floor' | 'ceil' | 'conservative' = 'conservative') {
  let col = p.collateralRaw
  if (colDelta === minInt256) col = 0n
  else if (colDelta > 0n) col += colDelta * INDEX / p.supplyIndex
  else if (colDelta < 0n) col += colDelta * INDEX / p.supplyIndex - 1n
  const collateralAfter = col > 0n ? stored(col) * p.supplyIndex / INDEX : 0n
  const next = { supplyIndex: p.supplyIndex, borrowIndex: p.borrowIndex, collateralRaw: stored(col), debtRaw: 0n }
  if (debtDelta === minInt256) return { collateralAfter, debtAfter: 0n, next }
  const change = rawChange(p, debtDelta)
  const feeNumerator = change > 0n ? change * BigInt(fee) : 0n
  const net = p.debtRaw + change + (feeNumerator + (feeRounding === 'ceil' ? 9999n : 0n)) / 10000n
  if (col <= 0n && net) throw new Error('Cannot withdraw all collateral with outstanding debt.')
  let debt = resolvedDebt(col, net)
  // Older T1 deployments floor the fee, newer ones ceil it. Compare *after*
  // re-ticking since the two inputs may land on opposite sides of a tick.
  if (feeRounding === 'conservative' && feeNumerator % 10000n) {
    const rounded = resolvedDebt(col, net + 1n)
    if (rounded.resolved > debt.resolved) debt.resolved = rounded.resolved
    if (rounded.next > debt.next) debt.next = rounded.next
  }
  next.debtRaw = debt.next
  return { collateralAfter, debtAfter: debt.resolved * p.borrowIndex / INDEX, next }
}

export function projectFluid(p: RawPosition, colDelta: bigint, debtDelta: bigint, fee: number) {
  const { collateralAfter, debtAfter } = advanceFluid(p, colDelta, debtDelta, fee)
  return { collateralAfter, debtAfter }
}
