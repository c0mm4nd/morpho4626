import { getDefaultConfig } from '@rainbow-me/rainbowkit'
import { injectedWallet, walletConnectWallet } from '@rainbow-me/rainbowkit/wallets'
import { fallback, http } from 'wagmi'
import { arbitrum, base, mainnet, optimism, polygon, unichain } from 'wagmi/chains'
import { chains } from './chains'
import { readRpcUrls } from './rpc'

export { chains }

// CORS-enabled public endpoints, tried after a user-configured RPC and before the chain default.
export const publicRpcUrls: Partial<Record<number, string>> = {
  [mainnet.id]: 'https://ethereum-rpc.publicnode.com',
  [base.id]: 'https://base-rpc.publicnode.com',
  [arbitrum.id]: 'https://arbitrum-one-rpc.publicnode.com',
  [optimism.id]: 'https://optimism-rpc.publicnode.com',
  [polygon.id]: 'https://polygon-bor-rpc.publicnode.com',
  [unichain.id]: 'https://unichain-rpc.publicnode.com',
  56: 'https://bsc-rpc.publicnode.com',
  // Monad's primary public RPC rate-limits bursts; its secondary host absorbs the overflow.
  143: 'https://rpc1.monad.xyz',
}

const projectId = import.meta.env.VITE_WALLETCONNECT_PROJECT_ID?.trim() ?? ''
const rpcUrls = readRpcUrls()

function transport(chainId: number) {
  const urls = [rpcUrls[`chain-${chainId}`], publicRpcUrls[chainId]].filter((url): url is string => !!url)
  return fallback([...urls.map((url) => http(url)), http()])
}

export const config = getDefaultConfig({
  appName: 'Morpho Console',
  projectId,
  wallets: [{
    groupName: 'Wallets',
    wallets: projectId ? [injectedWallet, walletConnectWallet] : [injectedWallet],
  }],
  chains,
  transports: Object.fromEntries(chains.map(({ id }) => [id, transport(id)])),
})

export const isSupportedChain = (chainId: number) => chains.some((chain) => chain.id === chainId)
