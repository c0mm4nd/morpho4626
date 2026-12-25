import { getDefaultConfig } from '@rainbow-me/rainbowkit'
import { injectedWallet, walletConnectWallet } from '@rainbow-me/rainbowkit/wallets'
import { http } from 'wagmi'
import { arbitrum, base, ink, katana, linea, mainnet, optimism, polygon, scroll, unichain, worldchain } from 'wagmi/chains'
import { readRpcUrls } from './rpc'

export const chains = [
  mainnet, base, arbitrum, optimism, polygon, unichain, katana, worldchain, ink, linea, scroll,
] as const

const projectId = import.meta.env.VITE_WALLETCONNECT_PROJECT_ID?.trim() ?? ''
const rpcUrls = readRpcUrls()

export const config = getDefaultConfig({
  appName: 'Morpho Console',
  projectId,
  wallets: [{
    groupName: 'Wallets',
    wallets: projectId ? [injectedWallet, walletConnectWallet] : [injectedWallet],
  }],
  chains,
  transports: Object.fromEntries(chains.map(({ id }) => [id, http(rpcUrls[`chain-${id}`] || undefined)])),
})
