import { fallback, http } from 'viem'

// Public priority is static. See docs/NETWORKS.md for the browser samples and batch limits.
export const publicRpcUrls: Record<number, readonly [string, string, ...string[]]> = {
  1: ['https://ethereum-rpc.publicnode.com', 'https://rpc-eth.blockmachine.io', 'https://eth.drpc.org'],
  10: ['https://mainnet.optimism.io', 'https://optimism-rpc.publicnode.com', 'https://rpc-optimism.blockmachine.io'],
  56: ['https://bsc-rpc.publicnode.com', 'https://bsc-dataseed.bnbchain.org', 'https://rpc-bsc.blockmachine.io'],
  100: ['https://rpc.gnosischain.com', 'https://gnosis-rpc.publicnode.com', 'https://gnosis.drpc.org'],
  130: ['https://unichain-rpc.publicnode.com', 'https://mainnet.unichain.org', 'https://unichain.drpc.org'],
  137: ['https://polygon-bor-rpc.publicnode.com', 'https://rpc-polygon.blockmachine.io', 'https://public.1rpc.io/matic'],
  143: ['https://rpc3.monad.xyz', 'https://rpc2.monad.xyz', 'https://rpc.monad.xyz'],
  146: ['https://rpc.soniclabs.com', 'https://sonic-rpc.publicnode.com', 'https://sonic-json-rpc.stakely.io'],
  196: ['https://rpc.xlayer.tech', 'https://rpc.nodeflare.app/xlayer/public', 'https://xlayer.drpc.org'],
  324: ['https://mainnet.era.zksync.io', 'https://public.1rpc.io/zksync2-era', 'https://zksync.drpc.org'],
  480: ['https://worldchain-mainnet.g.alchemy.com/public', 'https://rpc.swiftnodes.io/rpc/worldchain'],
  988: ['https://rpc.stable.xyz', 'https://stable-evm-rpc.publicnode.com'],
  999: ['https://hyperliquid-rpc.publicnode.com', 'https://rpc.hyperliquid.xyz/evm', 'https://hyperliquid.drpc.org'],
  1088: ['https://metis-rpc.publicnode.com', 'https://andromeda.metis.io/?owner=1088', 'https://metis.drpc.org'],
  1868: ['https://soneium-rpc.publicnode.com', 'https://rpc.soneium.org', 'https://soneium.drpc.org'],
  4217: ['https://tempo-rpc.publicnode.com', 'https://rpc.tempo.xyz', 'https://tempo-mainnet.drpc.org'],
  4326: ['https://mainnet.megaeth.com/rpc', 'https://megaeth.drpc.org'],
  4663: ['https://robinhood-rpc.publicnode.com', 'https://rpc-robinhood.blockmachine.io', 'https://robinhood.drpc.org'],
  5000: ['https://rpc.mantle.xyz', 'https://mantle-rpc.publicnode.com', 'https://rpc-mantle.blockmachine.io'],
  5042: ['https://arc-rpc.publicnode.com', 'https://rpc-arc.blockmachine.io', 'https://rpc.mainnet.arc.io'],
  8453: ['https://base-rpc.publicnode.com', 'https://rpc-base.blockmachine.io', 'https://base.drpc.org'],
  9745: ['https://rpc.swiftnodes.io/rpc/plasma', 'https://rpc.plasma.to'],
  42161: ['https://arb1.arbitrum.io/rpc', 'https://arbitrum-one-rpc.publicnode.com', 'https://arbitrum.drpc.org'],
  42220: ['https://celo-rpc.publicnode.com', 'https://celo-json-rpc.stakely.io', 'https://forno.celo.org'],
  43114: ['https://avalanche-c-chain-rpc.publicnode.com', 'https://api.avax.network/ext/bc/C/rpc', 'https://avalanche.drpc.org'],
  57073: ['https://rpc-gel.inkonchain.com', 'https://ink-rpc.publicnode.com', 'https://rpc-qnd.inkonchain.com'],
  59144: ['https://linea-rpc.publicnode.com', 'https://rpc.linea.build', 'https://linea.drpc.org'],
  534352: ['https://rpc.scroll.io', 'https://scroll-rpc.publicnode.com', 'https://scroll.drpc.org'],
  747474: ['https://rpc.katana.network', 'https://rpc.katanarpc.com', 'https://katana.drpc.org'],
}

function isDrpc(url: string) {
  return /(^|\.)drpc\.org\.?$/.test(new URL(url).hostname)
}

// The first provider needs room for cold connections and large multicalls.
export function rpcTimeout(index: number, count: number) {
  if (index === count - 1) return 10_000
  return index === 0 ? 9_000 : 9_500
}

function publicBatch(url: string) {
  const host = new URL(url).hostname
  // Five concurrent Lista multicalls otherwise share one 150–240 kB request
  // and the slowest call holds up (or forces a replay of) the whole batch.
  if (host === 'bsc-rpc.publicnode.com') return false
  if (host === 'rpc.swiftnodes.io' || host === 'public.1rpc.io') return false
  const small = host.endsWith('.drpc.org') || host.endsWith('.blockmachine.io')
  return { batchSize: small ? 3 : 5, wait: 0 }
}

// viem stops its HTTP timer as soon as fetch resolves. Buffer the body under
// that same timer, including streams that don't propagate the abort signal.
async function fetchRpc(input: RequestInfo | URL, init?: RequestInit) {
  const signal = init?.signal
  const aborted = new Promise<never>((_, reject) => {
    signal?.addEventListener('abort', () => reject(signal.reason), { once: true })
  })
  const response = await Promise.race([fetch(input, init), aborted])
  if (!response.body) return response
  return new Response(await Promise.race([response.arrayBuffer(), aborted]), response)
}

export function rpcTransport(chainId: number, custom?: string) {
  const urls = publicRpcUrls[chainId]
  const endpoints = !custom ? urls : isDrpc(custom)
    ? [...urls.filter(url => !isDrpc(url)), custom]
    : [custom, ...urls.filter(url => new URL(url).href !== new URL(custom).href)]
  return fallback(endpoints.map((url, i) => http(url, {
    retryCount: 0,
    timeout: rpcTimeout(i, endpoints.length),
    // MegaETH is read-only and its official RPC lacks eth_simulateV1.
    methods: chainId === 4326 && isDrpc(url) ? { exclude: ['eth_simulateV1'] } : undefined,
    fetchFn: fetchRpc,
    // A user gateway may accept only individual JSON-RPC requests.
    batch: url === custom ? false : publicBatch(url),
  })), { retryCount: 0, rank: false })
}
