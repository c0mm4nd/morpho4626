import { afterEach, expect, it, vi } from 'vitest'
import { zeroAddress } from 'viem'
import { fetchMorphoOpportunities, fetchRewardRows, fetchUserRewards } from './api'

afterEach(() => vi.unstubAllGlobals())

it('keeps valid Merkl campaigns after a malformed row and continues pagination', async () => {
  const item = { id: '1', chainId: 1, type: 'MORPHOSUPPLY', action: 'SUPPLY', identifier: zeroAddress, name: 'Reward', status: 'LIVE', apr: 1 }
  const fetch = vi.fn().mockResolvedValueOnce(Response.json([...Array(99).fill(item), null]))
    .mockResolvedValueOnce(Response.json([item]))
  vi.stubGlobal('fetch', fetch)
  const result = await fetchMorphoOpportunities()
  expect(result.partial).toBe(true)
  expect(result.rows).toHaveLength(100)
})

it('isolates malformed display entries and keeps strict validation for claim inputs', async () => {
  const reward = {
    distributionChainId: 1, recipient: zeroAddress, amount: '7', claimed: '0', pending: '0',
    token: { address: zeroAddress, chainId: 1, symbol: 'R', decimals: 18 }, root: '0x', proofs: [],
  }
  vi.stubGlobal('fetch', async () => Response.json([{ chain: { id: 1, name: 'Ethereum' }, rewards: [reward, { ...reward, amount: 'bad' }] }]))
  expect(await fetchRewardRows(zeroAddress, [1])).toMatchObject({ partial: true, rows: [{ amount: 7n }] })
  await expect(fetchUserRewards(zeroAddress, [1])).rejects.toThrow()
})
