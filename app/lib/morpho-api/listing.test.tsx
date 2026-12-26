import { renderToStaticMarkup } from 'react-dom/server'
import { afterEach, expect, it, vi } from 'vitest'
import { zeroAddress } from 'viem'
import { fetchAllListedMarkets, fetchAllListedVaultsByVersion, fetchUserBluePositions } from './rest'
import { useMarketRows, useVaultRows } from './rows'

const listing = vi.hoisted(() => ({ error: new Error('503'), refetch: vi.fn(), data: [] }))
vi.mock('./hooks', () => ({
  useListedMarketsMulti: () => listing,
  useListedVaultsMulti: () => listing,
  useTokenPricesMulti: () => ({ retry: vi.fn() }),
  useVaultApys: () => ({ failed: new Set() }),
  useCurators: () => new Map(),
}))
vi.mock('./onchain', () => ({
  useOnchainTokensMulti: () => ({ pendingChains: [], refetch: vi.fn() }),
  useOnchainMarketsMulti: () => ({ pendingChains: [], retry: vi.fn() }),
  useOnchainVaultAssetsMulti: () => ({ pendingChains: [], retry: vi.fn() }),
}))
vi.mock('@/lib/merkl/hooks', () => ({ useMerklRewards: () => ({}) }))
afterEach(() => {
  vi.unstubAllGlobals()
  vi.clearAllMocks()
})

it('retries the listing after HTTP 503 even when no dependent reads were created', () => {
  let retry: () => void
  function Lists() {
    const markets = useMarketRows(1)
    const vaults = useVaultRows(1)
    retry = () => {
      markets.retry([1])
      vaults.retry([1])
    }
    return null
  }
  renderToStaticMarkup(<Lists />)
  retry!()
  expect(listing.refetch).toHaveBeenCalledTimes(2)
})

it('skips invalid listing and wallet entries while reporting incomplete discovery', async () => {
  const market = {
    chain_id: 1, creation_timestamp: 1, market_id: '0x' + '0'.repeat(64), loan_token: zeroAddress,
    collateral_token: zeroAddress, oracle_address: zeroAddress, irm_address: zeroAddress, lltv_wad: '1',
  }
  const vault = { chain_id: 1, creation_timestamp: 1, vault_address: zeroAddress, asset_address: zeroAddress, name: 'V', symbol: 'v' }
  const position = { chain_id: 1, market_id: market.market_id, supply_shares: '1', borrow_shares: '0', collateral_assets: '0' }
  const pages = [
    [market, { ...market, lltv_wad: 'bad' }],
    [vault, { ...vault, asset_address: 'bad' }],
    [position, { ...position, borrow_shares: 'bad' }],
  ]
  vi.stubGlobal('fetch', async () => Response.json({ data: pages.shift() }))
  for (const result of [await fetchAllListedMarkets(), await fetchAllListedVaultsByVersion('v1'), await fetchUserBluePositions(zeroAddress)]) {
    expect(result.partial).toBe(true)
    expect(result.rows).toHaveLength(1)
  }
})

it('retains well-formed curators and signals an incomplete list', async () => {
  const { fetchCurators } = await import('./rest')
  const curator = { curator_id: '1', name: 'A', addresses: [{ chain_id: 1, curator_address: zeroAddress }] }
  vi.stubGlobal('fetch', async () => Response.json({ data: [curator, { ...curator, addresses: null }] }))
  expect(await fetchCurators()).toMatchObject({ partial: true, rows: [curator] })
})
