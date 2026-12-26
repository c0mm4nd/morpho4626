import { parseAbi, type Address } from 'viem'

type Savings = {
  address: Address
  name: string
  oracle?: Address
  bridgedAsset?: Address
}

// https://github.com/sparkdotfi/spark-address-registry/tree/master/src
// SUSDS, SUSDC, USDS and SSR_AUTH_ORACLE from each network's registry below.
function bridged(susds: Address, susdc: Address, usds: Address, oracle: Address): Savings[] {
  return [
    { address: susds, name: 'Spark Savings USDS (sUSDS)', oracle, bridgedAsset: usds },
    { address: susdc, name: 'Spark Savings USDC (sUSDC)', oracle },
  ]
}

export const SPARK_SAVINGS: Record<number, Savings[]> = {
  // Ethereum.sol
  1: [
    { address: '0xa3931d71877C0E7a3148CB7Eb4463524FEc27fbD', name: 'Spark Savings USDS (sUSDS)' },
    { address: '0xBc65ad17c5C0a2A4D159fa5a503f4992c7B545FE', name: 'Spark Savings USDC (sUSDC)' },
  ],
  // Optimism.sol
  10: bridged(
    '0xb5B2dc7fd34C249F4be7fB1fCea07950784229e0', '0xCF9326e24EBfFBEF22ce1050007A43A3c0B6DB55',
    '0x4F13a96EC5C4Cf34e442b46Bbd98a0791F20edC3', '0x6E53585449142A5E6D5fC918AE6BEa341dC81C68',
  ),
  // Unichain.sol
  130: bridged(
    '0xA06b10Db9F390990364A3984C04FaDf1c13691b5', '0x14d9143BEcC348920b68D123687045db49a016C6',
    '0x7E10036Acc4B56d4dFCa3b77810356CE52313F9C', '0x1566BFA55D95686a823751298533D42651183988',
  ),
  // Base.sol
  8453: bridged(
    '0x5875eEE11Cf8398102FdAd704C9E96607675467a', '0x3128a0F7f0ea68E7B7c9B00AFa7E41045828e858',
    '0x820C137fa70C8691f0e44Dc420a5e53c168921Dc', '0x65d946e533748A998B1f0E430803e39A6388f7a1',
  ),
  // Arbitrum.sol
  42161: bridged(
    '0xdDb46999F8891663a8F2828d25298f70416d7610', '0x940098b108fB7D0a7E374f6eDED7760787464609',
    '0x6491c05A82219b8D1479057361ff1654749b876b', '0xEE2816c1E1eed14d444552654Ed3027abC033A36',
  ),
}

export const savingsAbi = parseAbi([
  'function ssr() view returns (uint256)',
  'function getSSR() view returns (uint256)',
  'function getConversionRate() view returns (uint256)',
])

// sparkdotfi/xchain-ssr-oracle, SSROracleBase.sol. Both USDS and bridged sUSDS have 18 decimals.
// The conversion rate is USDS per share in rays. The SSR itself is a per-second growth factor.
export function bridgedAssets(shares: bigint, rate?: bigint) {
  return rate && rate > 0n ? shares * rate / 10n ** 27n : undefined
}
