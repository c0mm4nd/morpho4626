import { getParaswapContractMethodOffsets } from '@morpho-org/simulation-sdk'
import { getAddress, hexToBigInt, isAddressEqual, sliceHex, size, type Address, type Hex } from 'viem'
import { z } from 'zod'
import type { SwapSellQuote } from '../../../sdk/morphoSwapLeverage.js'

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

type Offsets = { exactAmount: bigint; limitAmount: bigint; quotedAmount: bigint }

const wordAt = (data: Hex, offset: bigint) =>
  Number(offset) + 32 <= size(data) ? hexToBigInt(sliceHex(data, Number(offset), Number(offset) + 32)) : null

/**
 * Locates the (exact, limit, quoted) amount words that the ParaswapAdapter rewrites in Augustus calldata.
 * The static table in simulation-sdk is wrong for methods whose data struct is dynamic (e.g.
 * swapExactAmountInOnUniswapV3 carries a 3-word ABI head), so the table is only trusted when it points at
 * the sold amount; otherwise the calldata is scanned for the `[srcAmount, limit, quotedAmount]` triple.
 * Fails closed when neither matches.
 */
export function resolveSellOffsets(callData: Hex, contractMethod: string, srcAmount: bigint, quotedAmount: bigint): Offsets {
  let table: Offsets | undefined
  try {
    table = getParaswapContractMethodOffsets(contractMethod)
  } catch {
    table = undefined
  }
  if (table && wordAt(callData, table.exactAmount) === srcAmount && wordAt(callData, table.quotedAmount) === quotedAmount) return table
  for (let offset = 4n; offset + 96n <= BigInt(size(callData)); offset += 32n) {
    if (wordAt(callData, offset) === srcAmount && wordAt(callData, offset + 64n) === quotedAmount) {
      return { exactAmount: offset, limitAmount: offset + 32n, quotedAmount: offset + 64n }
    }
  }
  throw new VeloraError(`Could not locate swap amounts in Velora calldata (${contractMethod}).`)
}

async function call<T extends z.ZodType>(url: string, schema: T, init?: RequestInit): Promise<z.infer<T>> {
  const response = await fetch(url, init)
  const body = await response.json().catch(() => ({}))
  if (!response.ok) throw new VeloraError(`Velora: ${(body as { error?: string }).error ?? response.statusText}`)
  return schema.parse(body)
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
  const offsets = resolveSellOffsets(callData, priceRoute.contractMethod, srcAmount, quoted)
  // The limit Augustus will enforce is the one encoded in calldata; use it for every safety check.
  const minDstAmount = wordAt(callData, offsets.limitAmount)!
  const expectedMin = (quoted * BigInt(10_000 - parameters.slippageBps)) / 10_000n
  if (minDstAmount < expectedMin) throw new VeloraError('Velora calldata allows more slippage than requested.')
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
