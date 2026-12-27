import { afterEach, expect, it, vi } from 'vitest'
import { zeroAddress } from 'viem'
import { loadEuler, loadLista } from './earn'
import { fetchEulerVaults } from './euler'
import { discover } from './positions/euler'
import { fetchListed } from './lista'

const signal = new AbortController().signal
const address = (n: number) => '0x' + n.toString(16).padStart(40, '0')
const position = {
  account: zeroAddress, asset: zeroAddress, chainId: 1, vault: address(1), vaultType: 'evk',
  shares: '10', assets: '10', borrowed: '0', isCollateral: true,
  subAccount: { enabledControllers: [address(2)] },
}
const controller = { ...position, vault: address(2), borrowed: '12447086', isCollateral: false }
function mockPages(...pages: unknown[]) {
  const fetch = vi.fn(async () => Response.json(pages.shift()))
  vi.stubGlobal('fetch', fetch)
  return fetch
}
afterEach(() => vi.unstubAllGlobals())

it('marks a short Euler page incomplete before it can skip a debt at offset 1', async () => {
  const fetch = mockPages(
    { data: [position], meta: { limit: 50, hasMore: true } },
    { data: [], meta: { total: 2, limit: 50, hasMore: false } },
  )
  const result = await discover(zeroAddress, signal)
  expect(result.partial).toBe(true)
  expect(result.rows).toHaveLength(1)
  expect(fetch).toHaveBeenCalledTimes(1)
})

it('checks enabled controllers even when V3 omits total', async () => {
  mockPages({ data: [position], meta: { limit: 50, hasMore: false } })
  expect((await discover(zeroAddress, signal)).incomplete).toEqual([1])
})

it.each([
  ['repeated page', position, 1, 2],
  ['wrong offset', controller, 0, 2],
  ['changed total', controller, 1, 3],
  ['malformed debt', { ...controller, borrowed: '-1' }, 1, 2],
] as const)('rejects a %s in account discovery', async (_, entry, offset, total) => {
  mockPages(
    { data: [position], meta: { limit: 1, offset: 0, total: 2, hasMore: true } },
    { data: [entry], meta: { limit: 1, offset, total, hasMore: false } },
  )
  expect((await discover(zeroAddress, signal)).partial).toBe(true)
})

it('reads all pages using the effective limit and retains separate EVC accounts', async () => {
  mockPages(
    { data: [position], meta: { limit: 1, offset: 0, hasMore: true } },
    { data: [controller], meta: { limit: 1, offset: 1, hasMore: true } },
    { data: [{ ...controller, account: address(1) }], meta: { limit: 1, offset: 2, hasMore: false } },
  )
  const result = await discover(zeroAddress, signal)
  expect(result).toMatchObject({ partial: false, incomplete: [] })
  expect(result.rows).toHaveLength(3)
})

const evk = {
  chainId: 1, address: address(1), name: 'Vault', symbol: 'EVK', vaultType: 'evk',
  asset: { address: zeroAddress, decimals: 6 }, totalAssets: '12', totalBorrows: '1',
  totalSupplyUsd: null, totalBorrowsUsd: null, utilization: 0.1, supplyApy: 1, borrowApy: 2,
  visibility: { explorableBorrow: true, explorableLend: true },
}
it('deduplicates Euler markets and earn vaults before checking visibility', async () => {
  const page = { data: [evk], meta: { total: 2, limit: 1 } }
  mockPages(page, page)
  expect(await fetchEulerVaults(1)).toMatchObject({ rows: [{ address: evk.address }], partial: true })
  mockPages(page, { data: [], meta: { total: 0 } }, page)
  const result = await loadEuler(1, signal)
  expect(result.partial).toBe(true)
  expect(result.rows).toHaveLength(1)
  mockPages({ data: [evk, { ...evk, address: address(2), visibility: {} }], meta: { total: 2 } }, { data: [], meta: { total: 0 } })
  const ok = await loadEuler(1, signal)
  expect(ok.rows).toHaveLength(1)
  expect(ok.partial).toBe(false)
})

it('does not silently lose Lista deposits on repeated vault pages or invalid entries', async () => {
  const vault = { address: address(1), asset: zeroAddress, name: 'V', assetSymbol: 'T', apy: '0', deposits: '1', depositsUsd: 1 }
  const list = Array.from({ length: 50 }, (_, i) => ({ ...vault, address: address(i + 1) }))
  const page = { data: { total: 100, list } }
  mockPages(page, page)
  const repeated = await loadLista(1, signal)
  expect(repeated.partial).toBe(true)
  expect(repeated.rows).toHaveLength(50)
  mockPages({ data: { total: 3, list: [vault, null, { ...vault, chain: 'bsc', address: address(3) }] } })
  const malformed = await loadLista(1, signal)
  expect(malformed.partial).toBe(true)
  expect(malformed.rows).toHaveLength(1)
})

it('keeps valid Lista markets when one fixed-term quote is malformed', async () => {
  const item = { id: '0x' + 'a'.repeat(64), chain: 'ethereum', rate: 0.02, termType: 1, utilization: 1, liquidity: 0, liquidityUsd: 0 }
  mockPages({ data: { total: 2, list: [item, { ...item, terms: [{ apr: 'bad' }] }] } })
  expect(await fetchListed('ethereum', signal)).toMatchObject({ partial: true, rows: [item] })
})

it('rejects a promised Euler continuation that is empty even without total', async () => {
  mockPages(
    { data: [controller], meta: { limit: 1, hasMore: true } },
    { data: [], meta: { limit: 1, hasMore: false } },
  )
  expect((await discover(zeroAddress, signal)).partial).toBe(true)
})

it('queries Unichain Euler Earn even when empty and discovers newly visible vaults', async () => {
  const empty = { data: [], meta: { total: 0, limit: 100, offset: 0 } }
  const fetch = mockPages(empty, empty)
  expect(await loadEuler(130, signal)).toEqual({ rows: [], partial: false })
  expect(fetch).toHaveBeenCalledWith(expect.stringContaining('/earn/vaults?chainId=130&'), expect.anything())
  mockPages(empty, { data: [{ ...evk, chainId: 130, vaultType: 'earn' }], meta: { total: 1 } })
  expect(await loadEuler(130, signal)).toMatchObject({
    rows: [{ kind: 'Euler Earn', href: '/earn/euler/130/' + evk.address }], partial: false,
  })
})
