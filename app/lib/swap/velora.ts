import { getParaswapContractMethodOffsets } from '@morpho-org/simulation-sdk'
import { getAddress, isAddressEqual, type Address, type Hex } from 'viem'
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

  const quoted = BigInt(priceRoute.destAmount)
  return {
    augustus: AUGUSTUS_V6_2,
    callData: tx.data as Hex,
    srcToken: parameters.srcToken,
    dstToken: parameters.dstToken,
    srcAmount: BigInt(priceRoute.srcAmount),
    quotedDstAmount: quoted,
    minDstAmount: (quoted * BigInt(10_000 - parameters.slippageBps)) / 10_000n,
    offsets: getParaswapContractMethodOffsets(priceRoute.contractMethod),
  }
}
