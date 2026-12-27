import { fallback, http } from 'viem'

// Public priority is static. See docs/NETWORKS.md for the browser samples and batch limits.
export const publicRpcUrls: Record<number, readonly [string, string, string]> = {
  1: ['https://ethereum-rpc.publicnode.com', 'https://mainnet.rpc.sentio.xyz', 'https://eth.drpc.org'],
  10: ['https://optimism-rpc.publicnode.com', 'https://optimism.drpc.org', 'https://optimism.rpc.sentio.xyz'],
  56: ['https://bsc.rpc.sentio.xyz', 'https://56.rpc.thirdweb.com', 'https://bsc-rpc.publicnode.com'],
  100: ['https://gnosis-rpc.publicnode.com', 'https://gnosis.drpc.org', 'https://rpc.gnosischain.com'],
  130: ['https://unichain-rpc.publicnode.com', 'https://unichain-mainnet.rpc.sentio.xyz', 'https://unichain.drpc.org'],
  137: ['https://polygon.drpc.org', 'https://polygon-bor-rpc.publicnode.com', 'https://matic.rpc.sentio.xyz'],
  143: ['https://143.rpc.thirdweb.com', 'https://monad-mainnet.rpc.sentio.xyz', 'https://rpc.swiftnodes.io/rpc/monad'],
  146: ['https://sonic-rpc.publicnode.com', 'https://sonic-mainnet.rpc.sentio.xyz', 'https://rpc.soniclabs.com'],
  196: ['https://xlayer.drpc.org', 'https://xlayer-mainnet.rpc.sentio.xyz', 'https://rpc.xlayer.tech'],
  324: ['https://zksync-era.rpc.sentio.xyz', 'https://324.rpc.thirdweb.com', 'https://mainnet.era.zksync.io'],
  480: ['https://480.rpc.thirdweb.com', 'https://worldchain-mainnet.g.alchemy.com/public', 'https://rpc.swiftnodes.io/rpc/worldchain'],
  988: ['https://stable-mainnet.rpc.sentio.xyz', 'https://rpc.stable.xyz', 'https://988.rpc.thirdweb.com'],
  999: ['https://hyperliquid.drpc.org', 'https://hyperevm.rpc.sentio.xyz', 'https://rpc.hyperliquid.xyz/evm'],
  1088: ['https://metis-rpc.publicnode.com', 'https://1088.rpc.thirdweb.com', 'https://andromeda.metis.io/?owner=1088'],
  1868: ['https://soneium-mainnet.rpc.sentio.xyz', 'https://soneium.drpc.org', 'https://rpc.soneium.org'],
  4217: ['https://tempo-rpc.publicnode.com', 'https://rpc.tempo.xyz', 'https://tempo-mainnet.drpc.org'],
  4326: ['https://megaeth.drpc.org', 'https://4326.rpc.thirdweb.com', 'https://mainnet.megaeth.com/rpc'],
  4663: ['https://robinhood-rpc.publicnode.com', 'https://4663.rpc.thirdweb.com', 'https://rpc-robinhood.blockmachine.io'],
  5000: ['https://rpc.mantle.xyz', 'https://mantle-rpc.publicnode.com', 'https://5000.rpc.thirdweb.com'],
  5042: ['https://arc.drpc.org', 'https://arc-rpc.publicnode.com', 'https://rpc.mainnet.arc.io'],
  8453: ['https://base-rpc.publicnode.com', 'https://base.rpc.sentio.xyz', 'https://base.drpc.org'],
  9745: ['https://9745.rpc.thirdweb.com', 'https://rpc.swiftnodes.io/rpc/plasma', 'https://rpc.plasma.to'],
  42161: ['https://arbitrum-one-rpc.publicnode.com', 'https://arbitrum-one.rpc.sentio.xyz', 'https://arbitrum.drpc.org'],
  42220: ['https://celo-rpc.publicnode.com', 'https://42220.rpc.thirdweb.com', 'https://celo-json-rpc.stakely.io'],
  43114: ['https://avalanche-c-chain-rpc.publicnode.com', 'https://api.avax.network/ext/bc/C/rpc', 'https://avalanche.rpc.sentio.xyz'],
  57073: ['https://ink-rpc.publicnode.com', 'https://rpc-gel.inkonchain.com', 'https://ink.drpc.org'],
  59144: ['https://linea-rpc.publicnode.com', 'https://linea.rpc.sentio.xyz', 'https://59144.rpc.thirdweb.com'],
  534352: ['https://scroll.rpc.sentio.xyz', 'https://scroll-rpc.publicnode.com', 'https://rpc.scroll.io'],
  747474: ['https://katana.rpc.sentio.xyz', 'https://rpc.katana.network', 'https://katana.drpc.org'],
}

export const rpcTimeout = 4_000

function publicBatch(url: string) {
  const host = new URL(url).hostname
  // SwiftNodes rejected two-item batches with HTTP 400.
  if (host === 'rpc.swiftnodes.io') return false
  const small = ['.drpc.org', '.rpc.sentio.xyz', '.rpc.thirdweb.com'].some(suffix => host.endsWith(suffix))
  return { batchSize: small ? 3 : 5, wait: 0 }
}

export function rpcTransport(chainId: number, custom?: string) {
  const urls = publicRpcUrls[chainId]
  const endpoints = custom ? [custom, ...urls.filter(url => new URL(url).href !== new URL(custom).href)] : urls
  return fallback(endpoints.map(url => http(url, {
    retryCount: 0,
    timeout: rpcTimeout,
    // A user gateway may accept only individual JSON-RPC requests.
    batch: url === custom ? false : publicBatch(url),
  })), { retryCount: 0, rank: false })
}
