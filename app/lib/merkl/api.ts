import { getAddress, type Address, type Hex } from 'viem'
import { z } from 'zod'
import { address as validAddress, decimals, parseEach, uint } from '@/lib/protocols/parse'

// Merkl API v4 (incentive campaigns on Morpho markets and vaults, and per-user claimable rewards).
export const MERKL_API_URL = 'https://api.merkl.xyz'
/** Over plain-http origins (local dev / preview) requests go through the Vite proxy: Merkl's CORS only allows HTTPS. */
const baseUrl = () => (typeof window !== 'undefined' && window.location.protocol === 'http:' ? '/merkl-api' : MERKL_API_URL)
/** Merkl Distributor: the same address on every chain Merkl distributes on (checked for code before claiming). */
export const MERKL_DISTRIBUTOR: Address = '0x3Ef3D8bA38EBe18DB133cEc108f4D14CE00Dd9Ae'

export const merklDistributorAbi = [{
  // `claim()` pays a recipient the user may have set earlier (`setClaimRecipient`); `claimWithRecipient`
  // lets msg.sender (claiming for itself) name the recipient explicitly, so we always use it with itself.
  type: 'function', name: 'claimWithRecipient', stateMutability: 'nonpayable', outputs: [],
  inputs: [
    { name: 'users', type: 'address[]' },
    { name: 'tokens', type: 'address[]' },
    { name: 'amounts', type: 'uint256[]' },
    { name: 'proofs', type: 'bytes32[][]' },
    { name: 'recipients', type: 'address[]' },
    { name: 'datas', type: 'bytes[]' },
  ],
}, {
  type: 'function', name: 'claimed', stateMutability: 'view',
  inputs: [{ name: 'user', type: 'address' }, { name: 'token', type: 'address' }],
  outputs: [{ name: 'amount', type: 'uint208' }, { name: 'timestamp', type: 'uint48' }, { name: 'merkleRoot', type: 'bytes32' }],
}] as const

export class MerklApiError extends Error {
  constructor(readonly status: number, message: string) {
    super(message)
  }
}

const address = validAddress.transform((value) => getAddress(value))
const bigint = z.union([uint, z.number().int().nonnegative()]).transform((value) => BigInt(value))

async function get<T extends z.ZodType>(path: string, schema: T, signal?: AbortSignal): Promise<z.infer<T>> {
  const response = await fetch(`${baseUrl()}${path}`, { signal, headers: { accept: 'application/json' } })
  if (!response.ok) throw new MerklApiError(response.status, `Merkl API ${response.status} on ${path.split('?')[0]}`)
  return schema.parse(await response.json())
}

const token = z.object({
  address,
  chainId: z.number(),
  symbol: z.string(),
  decimals,
  icon: z.string().optional().nullable(),
  price: z.number().optional().nullable(),
  /** Set on Merkl wrapper tokens (same symbol as the underlying, different contract). */
  underlyingTokenId: z.string().optional().nullable(),
})
export type MerklToken = z.infer<typeof token>

// Wrapper rewards can omit their logo. Resolve only their display icon, never the claim address.
export async function fetchUnderlyingIcon(id: string, signal?: AbortSignal) {
  const underlying = await get(`/v4/tokens/${encodeURIComponent(id)}`, token, signal)
  return underlying.icon ?? null
}

const opportunity = z.object({
  id: z.string(),
  chainId: z.number(),
  type: z.string(),
  action: z.string(),
  /** Vault address, or the first 20 bytes of a market id; a suffix such as `WHITELIST_CAMPAIGN` marks restricted campaigns. */
  identifier: z.string(),
  name: z.string(),
  status: z.string(),
  /** Percent (4.4 = 4.4%). */
  apr: z.number(),
  dailyRewards: z.number().optional().nullable(),
  latestCampaignEnd: z.string().optional().nullable(),
  depositUrl: z.string().optional().nullable(),
  rewardsRecord: z.object({
    breakdowns: z.array(z.object({ token, value: z.number().optional().nullable() })),
  }).optional().nullable(),
})
export type MerklOpportunity = z.infer<typeof opportunity>

/** Every live Morpho opportunity on Merkl (paged, 100 per page). */
export async function fetchMorphoOpportunities(signal?: AbortSignal) {
  const all: MerklOpportunity[] = []
  let partial = false
  for (let page = 0; page < 50; page++) {
    const items = await get(`/v4/opportunities?mainProtocolId=morpho&status=LIVE&items=100&page=${page}`, z.array(z.unknown()), signal)
    const rows = parseEach(opportunity, items)
    partial ||= rows.length !== items.length
    all.push(...rows)
    if (items.length < 100) return { rows: all, partial }
  }
  return { rows: all, partial: true }
}

const reward = z.object({
  distributionChainId: z.number(),
  recipient: address,
  /** Cumulative amount earned (the Merkle leaf); claimable = amount − claimed. */
  amount: bigint,
  claimed: bigint,
  /** Earned but not yet in a published root. */
  pending: bigint,
  token,
  root: z.string(),
  proofs: z.array(z.string().regex(/^0x[0-9a-fA-F]{64}$/).transform((v) => v as Hex)),
})
export type MerklReward = z.infer<typeof reward>

// Keep claim-time reads strict. A display-only response can retain separately validated rows.
export async function fetchRewardRows(user: Address, chainIds: number[], signal?: AbortSignal) {
  const query = new URLSearchParams(chainIds.map((id) => ['chainId', String(id)]))
  const raw = await get(`/v4/users/${user}/rewards?${query}`, z.array(z.unknown()), signal)
  const chains = parseEach(z.object({ rewards: z.array(z.unknown()) }), raw)
  const entries = chains.flatMap((c) => c.rewards)
  const rows = parseEach(reward, entries)
  return { rows, partial: chains.length !== raw.length || rows.length !== entries.length }
}

const userRewards = z.array(z.object({
  chain: z.object({ id: z.number(), name: z.string() }),
  rewards: z.array(reward),
}))

/** A user's rewards on the given chains (claimable, claimed and pending per token). */
export async function fetchUserRewards(user: Address, chainIds: number[], signal?: AbortSignal) {
  const query = new URLSearchParams(chainIds.map((id) => ['chainId', String(id)]))
  const chains = await get(`/v4/users/${user}/rewards?${query}`, userRewards, signal)
  return chains.flatMap((c) => c.rewards)
}
