import { dv } from '../leverage/euler/route'
import { vault } from '../leverage/fluid/route'
import { markets, usdc, weth } from '../leverage/pool/route'

// Stage 2A/2B fork receipts in docs/MULTI_PROTOCOL_{2A,2B}_FORK.md.
// Match the full route including chain and reserve. API discovery never grants write access.
const marketKeys = new Set([
  ...(['aave', 'spark'] as const).flatMap((protocol) =>
    [weth, usdc].map((token) => `${protocol}:1:${markets[protocol].pool}:${token}`)),
  `euler:1:${dv}`,
  `fluid:1:${vault}`,
  // api.lista.org/api/moolah/allMarkets
  'lista:1:0x497257af5216a1ab40a6671a05c69946c2df942a4d4d07a5f0081355eea1aa7b',
  'lista:56:0x88fc67f80bc90b7f089d186d8fcf2aa05b100f4268c02a5cf0d88e64602f7702',
].map((key) => key.toLowerCase()))

const vaultKeys = new Set([
  // api.lista.org/api/moolah/vault/list
  'lista:1:0x9651ae50a5763c6f9b883f9d50e8116281cfcab2',
  // api.fluid.instadapp.io/v2/lending/{chainId}/tokens — fUSDC
  'fluid:1:0x9Fb7b4477576Fe5B32be4C1843aFB1e55F251B33',
  'fluid:8453:0xf42f5795D9ac7e9D757dB633D693cD548Cfd9169',
  // v3.euler.finance/v3/{evk,earn}/vaults — eUSDC-2 and K3 Capital Earn USDC
  `euler:1:${dv}`,
  'euler:1:0x3B4802FDb0E5d74aA37d58FD77d63e93d4f9A4AF',
  // sparkdotfi/spark-address-registry/src/Ethereum.sol — SUSDS, SUSDC
  'spark:1:0xa3931d71877C0E7a3148CB7Eb4463524FEc27fbD',
  'spark:1:0xBc65ad17c5C0a2A4D159fa5a503f4992c7B545FE',
].map((key) => key.toLowerCase()))

export const verifiedMarket = (key: string) => marketKeys.has(key.toLowerCase())
export const verifiedVault = (key: string) => vaultKeys.has(key.toLowerCase())
