import { decodeFunctionData, getAddress, hexToBigInt, isAddressEqual, numberToHex, sliceHex, size, zeroAddress, type Address, type Hex } from 'viem'
import { z } from 'zod'
import type { SwapSellQuote } from '../../../sdk/morphoSwapLeverage.js'
import { augustusV6_2ExactInAbi } from './augustusV6_2'

// Velora (formerly ParaSwap) public API. Quotes target Augustus v6.2, which Bundler3's ParaswapAdapter supports.
export const VELORA_API_URL = 'https://api.paraswap.io'
const AUGUSTUS_V6_2 = '0x6A000F20005980200259B80c5102003040001068' as Address

const priceRouteSchema = z.object({
  srcToken: z.string(),
  destToken: z.string(),
  srcAmount: z.string(),
  destAmount: z.string(),
  contractMethod: z.string(),
  contractAddress: z.string(),
  version: z.string(),
}).loose()

const transactionSchema = z.object({ to: z.string(), data: z.string() }).loose()

export class VeloraError extends Error {}

async function call<T extends z.ZodType>(url: string, schema: T, init?: RequestInit): Promise<z.infer<T>> {
  const response = await fetch(url, init)
  const body = await response.json().catch(() => ({}))
  if (!response.ok) throw new VeloraError(`Velora: ${(body as { error?: string }).error ?? response.statusText}`)
  return schema.parse(body)
}

type Offsets = { exactAmount: bigint; limitAmount: bigint; quotedAmount: bigint }

const wordAt = (data: Hex, offset: bigint) =>
  Number(offset) + 32 <= size(data) ? hexToBigInt(sliceHex(data, Number(offset), Number(offset) + 32)) : null

type Component = { name: string; type: string; components?: readonly Component[] }
const isDynamic = (c: Component): boolean =>
  c.type === 'bytes' || c.type === 'string' || c.type.endsWith('[]') || (c.type === 'tuple' && (c.components ?? []).some(isDynamic))

/**
 * Decodes Augustus v6.2 exact-in calldata and derives the byte offsets the ParaswapAdapter rewrites
 * (fromAmount / toAmount / quotedAmount) from the ABI layout, following the head pointer for dynamic
 * structs (simulation-sdk's static table gets UniswapV2/V3 wrong). Rejects anything that is not a
 * whitelisted exact-in method, does not match the quote, pays out to a third party, or allows more
 * slippage than requested.
 */
export function verifySellCalldata(callData: Hex, expected: {
  contractMethod: string
  srcToken: Address
  dstToken: Address
  srcAmount: bigint
  quotedAmount: bigint
  minAmount: bigint
  paraswapAdapter: Address
}): { offsets: Offsets; limit: bigint } {
  let decoded: ReturnType<typeof decodeFunctionData<typeof augustusV6_2ExactInAbi>>
  try {
    decoded = decodeFunctionData({ abi: augustusV6_2ExactInAbi, data: callData })
  } catch {
    throw new VeloraError('Velora calldata is not a supported Augustus v6.2 exact-in swap.')
  }
  if (decoded.functionName !== expected.contractMethod) throw new VeloraError('Velora calldata does not match the quoted method.')

  const fragment = augustusV6_2ExactInAbi.find((f) => f.name === decoded.functionName)!
  const argIndex = fragment.inputs.findIndex((input) => input.type === 'tuple')
  const struct = fragment.inputs[argIndex] as Component
  const data = (decoded.args as readonly unknown[])[argIndex] as Record<string, bigint | Address | Hex>
  const fields = struct.components!.map((c) => c.name)

  const fromAmount = data.fromAmount as bigint
  const toAmount = data.toAmount as bigint
  const quotedAmount = data.quotedAmount as bigint
  if (fromAmount !== expected.srcAmount || quotedAmount !== expected.quotedAmount) throw new VeloraError('Velora calldata amounts do not match the quote.')
  if (toAmount > quotedAmount || toAmount < expected.minAmount) throw new VeloraError('Velora calldata limit is outside the requested slippage.')
  if ('srcToken' in data && (!isAddressEqual(data.srcToken as Address, expected.srcToken) || !isAddressEqual(data.destToken as Address, expected.dstToken))) {
    throw new VeloraError('Velora calldata tokens do not match the quote.')
  }
  const beneficiary = 'beneficiary' in data
    ? (data.beneficiary as Address)
    : getAddress(numberToHex((data.beneficiaryAndApproveFlag as bigint) & ((1n << 160n) - 1n), { size: 20 }))
  if (!isAddressEqual(beneficiary, zeroAddress) && !isAddressEqual(beneficiary, expected.paraswapAdapter)) {
    throw new VeloraError('Velora calldata pays the swap output to an unexpected beneficiary.')
  }

  // Preceding arguments are single static words; dynamic structs are referenced by a head pointer.
  const head = 4n + 32n * BigInt(argIndex)
  const base = isDynamic(struct) ? 4n + (wordAt(callData, head) ?? 0n) : head
  const exactAmount = base + 32n * BigInt(fields.indexOf('fromAmount'))
  const offsets = { exactAmount, limitAmount: base + 32n * BigInt(fields.indexOf('toAmount')), quotedAmount: base + 32n * BigInt(fields.indexOf('quotedAmount')) }
  if (wordAt(callData, offsets.exactAmount) !== fromAmount || wordAt(callData, offsets.limitAmount) !== toAmount || wordAt(callData, offsets.quotedAmount) !== quotedAmount) {
    throw new VeloraError('Could not locate swap amounts in Velora calldata.')
  }
  return { offsets, limit: toAmount }
}

/**
 * Builds an exact-in sell quote whose calldata can be executed by the ParaswapAdapter (`userAddress`).
 * `minDstAmount` applies `slippageBps` to the quoted output.
 */
export async function fetchSellQuote(parameters: {
  chainId: number
  srcToken: Address
  srcDecimals: number
  dstToken: Address
  dstDecimals: number
  amount: bigint
  slippageBps: number
  paraswapAdapter: Address
  signal?: AbortSignal
}): Promise<SwapSellQuote & { priceImpact?: number }> {
  if (parameters.amount <= 0n) throw new VeloraError('Swap amount must be greater than zero.')
  const query = new URLSearchParams({
    srcToken: parameters.srcToken,
    destToken: parameters.dstToken,
    amount: parameters.amount.toString(),
    srcDecimals: String(parameters.srcDecimals),
    destDecimals: String(parameters.dstDecimals),
    side: 'SELL',
    network: String(parameters.chainId),
    version: '6.2',
    userAddress: parameters.paraswapAdapter,
  })
  const { priceRoute } = await call(`${VELORA_API_URL}/prices?${query}`, z.object({ priceRoute: priceRouteSchema }), { signal: parameters.signal })
  if (!isAddressEqual(getAddress(priceRoute.contractAddress), AUGUSTUS_V6_2)) throw new VeloraError('Unexpected Augustus contract in Velora route.')

  const tx = await call(
    `${VELORA_API_URL}/transactions/${parameters.chainId}?ignoreChecks=true&ignoreGasEstimate=true`,
    transactionSchema,
    {
      method: 'POST',
      signal: parameters.signal,
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        srcToken: parameters.srcToken,
        destToken: parameters.dstToken,
        srcAmount: priceRoute.srcAmount,
        srcDecimals: parameters.srcDecimals,
        destDecimals: parameters.dstDecimals,
        slippage: parameters.slippageBps,
        priceRoute,
        userAddress: parameters.paraswapAdapter,
        partner: 'morpho-console',
      }),
    },
  )
  if (!isAddressEqual(getAddress(tx.to), AUGUSTUS_V6_2)) throw new VeloraError('Velora transaction targets an unexpected contract.')

  const callData = tx.data as Hex
  const srcAmount = BigInt(priceRoute.srcAmount)
  const quoted = BigInt(priceRoute.destAmount)
  // The limit Augustus enforces is the one encoded in calldata; it becomes the plan's minimum output.
  const { offsets, limit: minDstAmount } = verifySellCalldata(callData, {
    contractMethod: priceRoute.contractMethod,
    srcToken: parameters.srcToken,
    dstToken: parameters.dstToken,
    srcAmount,
    quotedAmount: quoted,
    minAmount: (quoted * BigInt(10_000 - parameters.slippageBps)) / 10_000n,
    paraswapAdapter: parameters.paraswapAdapter,
  })
  return {
    augustus: AUGUSTUS_V6_2,
    callData,
    srcToken: parameters.srcToken,
    dstToken: parameters.dstToken,
    srcAmount,
    quotedDstAmount: quoted,
    minDstAmount,
    offsets,
  }
}
