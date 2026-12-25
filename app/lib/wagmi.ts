import { getDefaultConfig } from '@rainbow-me/rainbowkit'
import { injectedWallet, walletConnectWallet } from '@rainbow-me/rainbowkit/wallets'
import { fallback, http } from 'wagmi'
import { arbitrum, base, ink, katana, linea, mainnet, optimism, polygon, scroll, unichain, worldchain } from 'wagmi/chains'
import { readRpcUrls } from './rpc'

export const chains = [
  mainnet, base, arbitrum, optimism, polygon, unichain, katana, worldchain, ink, linea, scroll,
] as const

// CORS-enabled public endpoints, tried after a user-configured RPC and before the chain default.
export const publicRpcUrls: Partial<Record<number, string>> = {
  [mainnet.id]: 'https://ethereum-rpc.publicnode.com',
  [base.id]: 'https://base-rpc.publicnode.com',
  [arbitrum.id]: 'https://arbitrum-one-rpc.publicnode.com',
  [optimism.id]: 'https://optimism-rpc.publicnode.com',
  [polygon.id]: 'https://polygon-bor-rpc.publicnode.com',
  [unichain.id]: 'https://unichain-rpc.publicnode.com',
  [ink.id]: 'https://ink-rpc.publicnode.com',
  [linea.id]: 'https://linea-rpc.publicnode.com',
  [scroll.id]: 'https://scroll-rpc.publicnode.com',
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
