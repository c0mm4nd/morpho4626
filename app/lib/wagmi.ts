import { getDefaultConfig } from '@rainbow-me/rainbowkit'
import { injectedWallet, walletConnectWallet } from '@rainbow-me/rainbowkit/wallets'
import { rpcTransport } from './rpcTransport'
import { chains } from './chains'
import { readRpcUrls } from './rpc'

export { chains }

export { publicRpcUrls } from './rpcTransport'

const projectId = import.meta.env.VITE_WALLETCONNECT_PROJECT_ID?.trim() ?? ''
const rpcUrls = readRpcUrls()

export const config = getDefaultConfig({
  appName: 'Lending Console',
  projectId,
  wallets: [{
    groupName: 'Wallets',
    wallets: projectId ? [injectedWallet, walletConnectWallet] : [injectedWallet],
  }],
  chains,
  transports: Object.fromEntries(chains.map(({ id }) => [id, rpcTransport(id, rpcUrls[`chain-${id}`])])),
})

export const isSupportedChain = (chainId: number) => chains.some((chain) => chain.id === chainId)
