import { getDefaultConfig } from '@rainbow-me/rainbowkit'
import { injectedWallet, walletConnectWallet } from '@rainbow-me/rainbowkit/wallets'
import { fallback, http } from 'wagmi'
import { chains } from './chains'
import { readRpcUrls } from './rpc'

export { chains }

// CORS-enabled public endpoints, tried after a user-configured RPC and before the chain default.
export const publicRpcUrls: Partial<Record<number, string>> = {
  1: 'https://ethereum-rpc.publicnode.com',
  10: 'https://optimism-rpc.publicnode.com',
  56: 'https://bsc-rpc.publicnode.com',
  100: 'https://rpc.gnosischain.com',
  130: 'https://unichain-rpc.publicnode.com',
  137: 'https://polygon-bor-rpc.publicnode.com',
  143: 'https://rpc1.monad.xyz',
  146: 'https://rpc.soniclabs.com',
  196: 'https://rpc.xlayer.tech',
  324: 'https://mainnet.era.zksync.io',
  480: 'https://worldchain-mainnet.g.alchemy.com/public',
  988: 'https://rpc.stable.xyz',
  999: 'https://rpc.hyperliquid.xyz/evm',
  1088: 'https://andromeda.metis.io/?owner=1088',
  1868: 'https://rpc.soneium.org',
  4217: 'https://rpc.tempo.xyz',
  4326: 'https://mainnet.megaeth.com/rpc',
  4663: 'https://rpc.mainnet.chain.robinhood.com',
  5000: 'https://rpc.mantle.xyz',
  5042: 'https://rpc.mainnet.arc.io',
  8453: 'https://base-rpc.publicnode.com',
  9745: 'https://rpc.plasma.to',
  42161: 'https://arbitrum-one-rpc.publicnode.com',
  42220: 'https://forno.celo.org',
  43114: 'https://api.avax.network/ext/bc/C/rpc',
  57073: 'https://rpc-gel.inkonchain.com',
  59144: 'https://rpc.linea.build',
  534352: 'https://rpc.scroll.io',
  747474: 'https://rpc.katana.network',
}

const projectId = import.meta.env.VITE_WALLETCONNECT_PROJECT_ID?.trim() ?? ''
const rpcUrls = readRpcUrls()

function transport(chainId: number) {
  const urls = [rpcUrls[`chain-${chainId}`], publicRpcUrls[chainId]].filter((url): url is string => !!url)
  const defaultUrl = chains.find((chain) => chain.id === chainId)?.rpcUrls.default.http[0]
  return fallback([...new Set([...urls, defaultUrl])].map((url) => http(url)))
}

export const config = getDefaultConfig({
  appName: 'Lending Console',
  projectId,
  wallets: [{
    groupName: 'Wallets',
    wallets: projectId ? [injectedWallet, walletConnectWallet] : [injectedWallet],
  }],
  chains,
  transports: Object.fromEntries(chains.map(({ id }) => [id, transport(id)])),
})

export const isSupportedChain = (chainId: number) => chains.some((chain) => chain.id === chainId)
