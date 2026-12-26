import { getChainAddresses, registerCustomAddresses } from '@morpho-org/blue-sdk'
import { defineChain, zeroAddress, type Address, type Chain } from 'viem'
import {
  arbitrum, base, bsc, hyperEvm, katana, mainnet, monad, optimism, polygon, stable, tempo, unichain, worldchain, xLayer,
} from 'wagmi/chains'

const multicall3 = { address: '0xcA11bde05977b3631167028862bE2a173976CA11' as Address }

/** Circle's Arc (https://docs.arc.io/arc/references/connect-to-arc). Native gas token is USDC. */
export const arc = defineChain({
  id: 5042,
  name: 'Arc',
  nativeCurrency: { name: 'USDC', symbol: 'USDC', decimals: 18 },
  rpcUrls: { default: { http: ['https://rpc.mainnet.arc.io'] } },
  blockExplorers: { default: { name: 'Arc Explorer', url: 'https://explorer.arc.io' } },
  contracts: { multicall3 },
})

/** Robinhood Chain, an Arbitrum L2 (https://docs.robinhood.com/chain). */
export const robinhood = defineChain({
  id: 4663,
  name: 'Robinhood Chain',
  nativeCurrency: { name: 'Ether', symbol: 'ETH', decimals: 18 },
  rpcUrls: { default: { http: ['https://rpc.mainnet.chain.robinhood.com'] } },
  blockExplorers: { default: { name: 'Blockscout', url: 'https://robinhoodchain.blockscout.com' } },
  contracts: { multicall3 },
})

// viem's Tempo, HyperEVM and Katana definitions omit Multicall3 (deployed at the canonical address on all
// three), and Tempo's default RPC host does not answer, so patch them here.
const tempoChain: Chain = {
  ...tempo,
  rpcUrls: { default: { http: ['https://rpc.tempo.xyz'] } },
  contracts: { ...tempo.contracts, multicall3 },
}
const hyperEvmChain: Chain = { ...hyperEvm, contracts: { ...hyperEvm.contracts, multicall3 } }
const katanaChain: Chain = { ...katana, contracts: { ...katana.contracts, multicall3 } }

/**
 * Every chain the Morpho Read API (`GET /v0/chains`) actively indexes (plus BNB Chain for other protocols), i.e. with a non-null
 * `last_indexed_block` (Alpen 29032 is listed but not indexed yet). Order drives the chain switcher.
 */
export const chains = [
  mainnet, base, arbitrum, katanaChain, hyperEvmChain, monad, polygon, unichain, optimism, worldchain,
  arc, robinhood, xLayer, stable, tempoChain,
  // Not indexed by Morpho; here for Lista Lending (Moolah) and Aave v3.
  bsc,
] as const

// blue-sdk 5.x has no entries for these chains. Addresses come from Morpho's official registry
// (@morpho-org/blue-sdk 8.8.0). Bundler3 was never deployed there, so its slots stay zero and
// leverage is reported as unavailable (see `chainCapabilities`).
const noBundler3 = { bundler3: zeroAddress, generalAdapter1: zeroAddress }
registerCustomAddresses({
  addresses: {
    5042: {
      morpho: '0x34CD04070dD72b14E241112F6d83812Df5Af7fCD',
      adaptiveCurveIrm: '0xF02615d094Fc02fC031C35fe705e175aA4653f20',
      permit2: '0x000000000022D473030F116dDEE9F6B43aC78BA3',
      vaultV2Factory: '0x3b0eefaBfa22ec7CF2c73877ac16e78D76749f12',
      bundler3: noBundler3,
    },
    4663: {
      morpho: '0x9D53d5E3bd5E8d4Cbfa6DB1ca238AEA02E651010',
      adaptiveCurveIrm: '0x2BD3d5965B26B51814AC95127B2b80dD6CcC0fa1',
      permit2: '0x000000000022D473030F116dDEE9F6B43aC78BA3',
      vaultV2Factory: '0x0FBad98595b0186dA120E41f77C102beb49f803c',
      wNative: '0x0Bd7D308f8E1639FAb988df18A8011f41EAcAD73',
      bundler3: noBundler3,
    },
    196: {
      morpho: '0xeb00C490E888286357dC5B0a35D37D9260D11Ab5',
      adaptiveCurveIrm: '0x5688FF1aBC4089cB69dC0F56727E696A49D77E24',
      permit2: '0x000000000022D473030F116dDEE9F6B43aC78BA3',
      vaultV2Factory: '0x63D6eAc0d16D57dd131D9023ADb060277d3237d7',
      wNative: '0xe538905cf8410324e03A5A23C1c177a474D59b2b',
      bundler3: noBundler3,
    },
  },
})

export type ChainCapabilities = {
  /** Bundler3 + GeneralAdapter1: flash-loan leverage through the ERC-4626 / LitePSM routes. */
  leverage: boolean
  /** Bundler3 ParaswapAdapter: the Velora swap route. */
  swap: boolean
}

export function chainCapabilities(chainId: number): ChainCapabilities {
  try {
    const { bundler3 } = getChainAddresses(chainId)
    const leverage = bundler3.generalAdapter1 !== zeroAddress
    return { leverage, swap: leverage && !!bundler3.paraswapAdapter }
  } catch {
    return { leverage: false, swap: false }
  }
}
