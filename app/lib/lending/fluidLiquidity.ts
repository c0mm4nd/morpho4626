import { encodeAbiParameters, formatUnits, keccak256, parseAbi, type Address, type PublicClient } from 'viem'

const abi = parseAbi(['function readFromStorage(bytes32) view returns (uint256)'])

// LiquiditySlotsLink and UserModule._minOperateAmount (FluidLiquidityError 11024).
// https://etherscan.io/address/0xbabdde2060797e135b79616920ca350ad7c88e94#code
export function liquidityMinimum(config: bigint, decimals: number) {
  const storedDecimals = Number(config >> 44n & 31n)
  // Older deployments store the update threshold (10 or 30) in these bits.
  // Never interpret the rest of that field as an explicit minimum exponent.
  const exponent = storedDecimals === decimals && storedDecimals !== 10 ? Number(config >> 49n & 31n) : 0
  return 10n ** BigInt(exponent || Math.max(3, decimals - 6))
}

export async function readLiquidityMinimum(client: PublicClient, blockNumber: bigint, liquidity: Address,
  token: Address, decimals: number) {
  // _exchangePricesAndConfig[token] is mapping slot 5 in Liquidity.
  const slot = keccak256(encodeAbiParameters([{ type: 'address' }, { type: 'uint256' }], [token, 5n]))
  const word = await client.readContract({ address: liquidity, abi, blockNumber, functionName: 'readFromStorage', args: [slot] })
  if (!word) throw new Error('Fluid Liquidity token configuration unavailable.')
  return liquidityMinimum(word, decimals)
}

export function minimumMessage(minimum: bigint, decimals: number, symbol: string) {
  return `Below Fluid Liquidity minimum of ${formatUnits(minimum, decimals)} ${symbol} (${minimum} base units).`
}
