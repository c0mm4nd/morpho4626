import { useState } from 'react'
import { getAddress, isAddress } from 'viem'
import { cn } from '@/lib/utils'
import type { ProtocolId } from '@/lib/protocols/types'

const chainSlugs: Record<number, string> = {
  1: 'ethereum', 10: 'optimism', 56: 'bsc', 100: 'gnosis', 130: 'unichain', 137: 'polygon', 143: 'monad',
  146: 'sonic', 196: 'x-layer', 324: 'zksync-era', 480: 'world-chain', 988: 'stable', 999: 'hyperevm',
  1088: 'metis', 1868: 'soneium', 4217: 'tempo', 4326: 'megaeth', 4663: 'robinhood-chain', 5000: 'mantle',
  5042: 'arc', 8453: 'base', 9745: 'plasma', 42161: 'arbitrum', 42220: 'celo', 43114: 'avalanche',
  57073: 'ink', 59144: 'linea', 534352: 'scroll', 747474: 'katana',
}
const trustWallet: Record<number, string> = {
  1: 'ethereum', 10: 'optimism', 56: 'smartchain', 100: 'xdai', 137: 'polygon', 143: 'monad',
  146: 'sonic', 196: 'xlayer', 324: 'zksync', 480: 'worldchain', 999: 'hyperevm', 1088: 'metis',
  5000: 'mantle', 8453: 'base', 9745: 'plasma', 42161: 'arbitrum', 42220: 'celo',
  43114: 'avalanchec', 59144: 'linea', 534352: 'scroll',
}
const protocolSlugs: Record<ProtocolId, string> = {
  morpho: 'morpho', aave: 'aave', spark: 'spark', fluid: 'fluid', lista: 'lista-dao', euler: 'euler-v2',
}

type Token = { chainId?: number; address?: string; logo_uri?: string | null; symbol?: string | null }

export function tokenSources({ chainId, address, logo_uri, symbol }: Token) {
  const urls = new Set<string>()
  // Aave's placeholder URLs return HTTP 200 even when there is no asset image.
  if (logo_uri?.startsWith('https://') && !logo_uri.includes('/tokens/placeholder/')) urls.add(logo_uri)
  // AaveKit supplies a real GHO image on Ethereum, but placeholder artwork on e.g. Ink.
  if (symbol === 'GHO' && logo_uri?.startsWith('https://images.aave.com/') && logo_uri.includes('/tokens/placeholder/')) {
    urls.add('https://images.aave.com/o95n6GyU4fu3Ba8cwSTSWxSzqC5pAmSRMGJAO0b4xqc/256/tokens/1/0x40d16fc0246ad3160ccc09b8d0d3a2cd28ae6c2f/0c5c5cb7-d002-400b-9958-246451bc5e41')
  }
  if (symbol) urls.add(`https://cdn.morpho.org/assets/logos/${encodeURIComponent(symbol.replace('₮', 'T').toLowerCase())}.svg`)
  if (chainId && address && isAddress(address, { strict: false })) {
    const folder = trustWallet[chainId] ?? chainSlugs[chainId]
    if (folder) urls.add(`https://raw.githubusercontent.com/trustwallet/assets/master/blockchains/${folder}/assets/${getAddress(address)}/logo.png`)
    urls.add(`https://token-icons.llamao.fi/icons/tokens/${chainId}/${address.toLowerCase()}`)
  }
  return [...urls]
}

// Reset the entire fallback sequence when a recycled table cell changes assets.
function ImageChain({ sources, label, kind, className }: {
  sources: string[]; label: string; kind: 'chain' | 'protocol' | 'token' | 'curator'; className?: string
}) {
  const [index, setIndex] = useState(0)
  const src = sources[index]
  return (
    <span aria-hidden data-icon={kind} title={label} className={cn('inline-grid size-4 shrink-0 place-items-center overflow-hidden rounded-full bg-muted align-middle text-[9px] font-semibold uppercase', className)}>
      {src ? <img key={src} src={src} alt="" referrerPolicy="no-referrer" loading="lazy" decoding="async"
        className="size-full object-contain" onError={() => setIndex(index + 1)} />
        : kind === 'token' ? label.slice(0, 2) : <span data-letter={label[0]} className="before:content-[attr(data-letter)]" />}
    </span>
  )
}

export function TokenIcon({ token, symbol, className }: { token?: Token; symbol?: string; className?: string }) {
  const label = token?.symbol ?? symbol ?? '?'
  const sources = tokenSources({ ...token, symbol: token?.symbol ?? symbol })
  return <ImageChain key={sources.join('|')} kind="token" label={label} sources={sources} className={cn('size-5 border border-background', className)} />
}

export function ProtocolIcon({ protocol, className }: { protocol: ProtocolId; className?: string }) {
  return <ImageChain key={protocol} kind="protocol" label={protocol} className={className}
    sources={[`https://icons.llamao.fi/icons/protocols/${protocolSlugs[protocol]}`]} />
}

export function ChainIcon({ chainId, className }: { chainId: number; className?: string }) {
  const slug = chainSlugs[chainId]
  return <ImageChain key={chainId} kind="chain" label={slug ?? String(chainId)} className={className}
    sources={slug ? [`https://icons.llamao.fi/icons/chains/rsz_${slug}.jpg`] : []} />
}

export function CuratorIcon({ src, name }: { src: string; name: string }) {
  return <ImageChain key={src} kind="curator" label={name} sources={[src]} />
}
