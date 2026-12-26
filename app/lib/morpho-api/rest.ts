import { getAddress, type Address, type Hex } from 'viem'
import { z } from 'zod'
import { address as validAddress, parseEach, uint } from '@/lib/protocols/parse'

// Morpho Read API (REST). The GraphQL API is retired on 2027-01-31, so every read goes through here.
export const MORPHO_API_URL = 'https://api.morpho.org'

const address = validAddress.transform((value) => getAddress(value))
const hex = z.string().regex(/^0x[0-9a-fA-F]{64}$/).transform((value) => value as Hex)
const bigint = z.union([uint, z.number().int().nonnegative()]).transform((value) => BigInt(value))
const optionalBigint = bigint.nullable().optional()

export class MorphoApiError extends Error {
  constructor(readonly status: number, message: string) {
    super(message)
  }
}

async function get<T extends z.ZodType>(path: string, schema: T, signal?: AbortSignal): Promise<z.infer<T>> {
  const response = await fetch(`${MORPHO_API_URL}${path}`, { signal, headers: { accept: 'application/json' } })
  if (!response.ok) throw new MorphoApiError(response.status, `Morpho API ${response.status} on ${path}`)
  return schema.parse(await response.json())
}

const page = <T extends z.ZodType>(item: T) => z.object({ data: z.array(item), cursor: z.string().nullable().optional() })
const single = <T extends z.ZodType>(item: T) => z.object({ data: item })

// Follows the opaque cursor until exhaustion. List routes cap `limit` at 1000, user-position routes at 100.
async function getPages<T extends z.ZodType>(path: string, params: Record<string, string>, item: T, signal?: AbortSignal, limit = 1000) {
  const items: z.infer<T>[] = []
  let partial = false
  let cursor: string | null | undefined
  do {
    const query = new URLSearchParams({ ...params, limit: String(limit), ...(cursor ? { cursor } : {}) })
    const result = await get(`${path}?${query}`, page(z.unknown()), signal)
    const rows = parseEach(item, result.data)
    partial ||= rows.length !== result.data.length
    items.push(...rows)
    cursor = result.cursor
  } while (cursor)
  return { rows: items, partial }
}

async function getAll<T extends z.ZodType>(path: string, params: Record<string, string>, item: T, signal?: AbortSignal) {
  return (await getPages(path, params, item, signal)).rows
}

export const selector = (chainId: number, id: string) => `${chainId}:${id}`

const marketSchema = z.object({
  chain_id: z.number(),
  market_id: hex,
  loan_token: address,
  collateral_token: address,
  oracle_address: address,
  irm_address: address,
  lltv_wad: bigint.refine((value) => value <= 10n ** 18n),
  creation_timestamp: z.number(),
})
export type ApiMarket = z.infer<typeof marketSchema>

/** Every listed Blue market on every chain (one request today; follows the cursor if that changes). */
export const fetchAllListedMarkets = (signal?: AbortSignal) => getPages('/v0/blue/markets', { listed: 'true' }, marketSchema, signal)

export const fetchListedMarkets = (chainId: number, signal?: AbortSignal) =>
  getAll('/v0/blue/markets', { chain_id: String(chainId), listed: 'true' }, marketSchema, signal)

export const fetchMarketsById = (chainId: number, marketIds: Hex[], signal?: AbortSignal) =>
  getAll('/v0/blue/markets', { chain_id: String(chainId), market_id: marketIds.join(',') }, marketSchema, signal)

const marketStateSchema = z.object({
  chain_id: z.number(),
  market_id: hex,
  last_accrual_timestamp: z.number(),
  total_supply_assets: bigint,
  total_supply_shares: bigint,
  total_borrow_assets: bigint,
  total_borrow_shares: bigint,
  fee_wad: bigint,
  rate_at_target_per_second_wad: optionalBigint,
})
export type ApiMarketState = z.infer<typeof marketStateSchema>

export const fetchMarketState = (chainId: number, marketId: Hex, signal?: AbortSignal) =>
  get(`/v0/blue/markets/${selector(chainId, marketId)}/state`, single(marketStateSchema), signal).then((r) => r.data)

const marketLiquiditySchema = z.object({ market_liquidity: bigint, reallocatable_liquidity: bigint })
export const fetchMarketLiquidity = (chainId: number, marketId: Hex, signal?: AbortSignal) =>
  get(`/v0/blue/markets/${selector(chainId, marketId)}/liquidity`, single(marketLiquiditySchema), signal).then((r) => r.data)

const vaultV1Schema = z.object({
  chain_id: z.number(),
  vault_address: address,
  name: z.string(),
  symbol: z.string(),
  asset_address: address,
  performance_fee_wad: optionalBigint,
  performance_fee_recipient: address.nullable().optional(),
  owner: address.nullable().optional(),
  curator: address.nullable().optional(),
  guardian: address.nullable().optional(),
  creation_timestamp: z.number(),
})
const vaultV2Schema = z.object({
  chain_id: z.number(),
  vault_address: address,
  name: z.string(),
  symbol: z.string(),
  asset_address: address,
  performance_fee_wad: optionalBigint,
  performance_fee_recipient: address.nullable().optional(),
  management_fee_wad: optionalBigint,
  management_fee_recipient: address.nullable().optional(),
  owner: address.nullable().optional(),
  curator: address.nullable().optional(),
  creation_timestamp: z.number(),
})

export type VaultVersion = 'v1' | 'v2'
export type ApiVault = {
  version: VaultVersion
  chainId: number
  address: Address
  name: string
  symbol: string
  asset: Address
  performanceFee: bigint | null
  managementFee: bigint | null
  owner: Address | null
  curator: Address | null
  guardian: Address | null
  performanceFeeRecipient: Address | null
  managementFeeRecipient: Address | null
  createdAt: number
}

/** Every listed vault of one version across all chains. */
export async function fetchAllListedVaultsByVersion(version: VaultVersion, signal?: AbortSignal) {
  if (version === 'v1') {
    const { rows, partial } = await getPages('/v0/vaults-v1', { listed: 'true' }, vaultV1Schema, signal)
    return { rows: rows.map((v) => toVault(version, v)), partial }
  }
  const { rows, partial } = await getPages('/v0/vaults-v2', { listed: 'true' }, vaultV2Schema, signal)
  return { rows: rows.map((v) => toVault(version, { ...v, guardian: null })), partial }
}

/** Listed vaults of one version. The list routes ignore `chain_id` when `listed=true`, so filter client-side. */
export async function fetchListedVaultsByVersion(version: VaultVersion, chainId: number, signal?: AbortSignal): Promise<ApiVault[]> {
  const params = { chain_id: String(chainId), listed: 'true' }
  const vaults = version === 'v1'
    ? (await getAll('/v0/vaults-v1', params, vaultV1Schema, signal)).map((vault) => toVault('v1', vault))
    : (await getAll('/v0/vaults-v2', params, vaultV2Schema, signal)).map((vault) => toVault('v2', { ...vault, guardian: null }))
  return vaults.filter((vault) => vault.chainId === chainId)
}

/** Both versions; one failing side does not discard the other (only both failing throws). */
export async function fetchListedVaults(chainId: number, signal?: AbortSignal): Promise<ApiVault[]> {
  const results = await Promise.allSettled([
    fetchListedVaultsByVersion('v1', chainId, signal),
    fetchListedVaultsByVersion('v2', chainId, signal),
  ])
  if (results.every((r) => r.status === 'rejected')) throw (results[0] as PromiseRejectedResult).reason
  return results.flatMap((r) => (r.status === 'fulfilled' ? r.value : []))
}

function toVault(version: VaultVersion, vault: z.infer<typeof vaultV1Schema> & { management_fee_wad?: bigint | null; management_fee_recipient?: Address | null }): ApiVault {
  return {
    version,
    chainId: vault.chain_id,
    address: vault.vault_address,
    name: vault.name,
    symbol: vault.symbol,
    asset: vault.asset_address,
    performanceFee: vault.performance_fee_wad ?? null,
    managementFee: vault.management_fee_wad ?? null,
    owner: vault.owner ?? null,
    curator: vault.curator ?? null,
    guardian: vault.guardian ?? null,
    performanceFeeRecipient: vault.performance_fee_recipient ?? null,
    managementFeeRecipient: vault.management_fee_recipient ?? null,
    createdAt: vault.creation_timestamp,
  }
}

const vaultStateSchema = z.object({
  total_assets: bigint,
  total_supply: bigint,
  withdrawable_assets: optionalBigint,
  share_price_ray: optionalBigint,
})
export type ApiVaultState = z.infer<typeof vaultStateSchema>

// Vault V2 state and APY averages only exist under /v1.
const vaultBase = (version: VaultVersion) => (version === 'v1' ? '/v0/vaults-v1' : '/v1/vaults-v2')

export const fetchVaultState = (version: VaultVersion, chainId: number, vault: Address, signal?: AbortSignal) =>
  get(`${vaultBase(version)}/${selector(chainId, vault)}/state`, single(vaultStateSchema), signal).then((r) => r.data)

export type ApyLookback = 'six_hours' | 'one_day' | 'seven_days' | 'thirty_days'
const apySchema = z.object({ apy: z.number().nullable(), apy_excluding_loss: z.number().nullable().optional() })

export const fetchVaultApy = (version: VaultVersion, chainId: number, vault: Address, lookback: ApyLookback = 'one_day', signal?: AbortSignal) =>
  get(`${vaultBase(version)}/${selector(chainId, vault)}/apy-averages?lookback=${lookback}`, single(apySchema), signal)
    .then((r) => r.data.apy)

const v1AllocationSchema = z.object({
  allocations: z.array(z.object({
    market_id: hex,
    supply_assets: bigint,
    supply_cap: bigint,
    supply_queue_index: z.number().nullable(),
    withdraw_queue_index: z.number().nullable(),
  })),
})
export type ApiVaultAllocation = { marketId: Hex; supplyAssets: bigint; supplyCap: bigint | null }

export async function fetchVaultAllocations(version: VaultVersion, chainId: number, vault: Address, signal?: AbortSignal): Promise<ApiVaultAllocation[]> {
  if (version === 'v1') {
    const { data } = await get(`/v0/vaults-v1/${selector(chainId, vault)}/allocations`, single(v1AllocationSchema), signal)
    return data.allocations.map((a) => ({ marketId: a.market_id, supplyAssets: a.supply_assets, supplyCap: a.supply_cap }))
  }
  // Vault V2 allocates through adapters; only Morpho Blue market caps are surfaced here.
  const v2Schema = single(z.object({
    allocations: z.array(z.object({
      caps: z.array(z.object({
        cap_type: z.string(),
        market_id: hex.nullable().optional(),
        allocated_assets: bigint,
        absolute_cap: optionalBigint,
      })),
    })),
  }))
  const { data } = await get(`/v0/vaults-v2/${selector(chainId, vault)}/allocations`, v2Schema, signal)
  return data.allocations.flatMap((adapter) => adapter.caps.flatMap((cap) =>
    cap.cap_type === 'market_v1' && cap.market_id
      ? [{ marketId: cap.market_id, supplyAssets: cap.allocated_assets, supplyCap: cap.absolute_cap ?? null }]
      : [],
  ))
}

const tokenSchema = z.object({
  chain_id: z.number(),
  address,
  name: z.string().nullable().optional(),
  symbol: z.string().nullable().optional(),
  decimals: z.number(),
  logo_uri: z.string().nullable().optional(),
  tags: z.array(z.string()).nullable().optional(),
})
export type ApiToken = z.infer<typeof tokenSchema>

export const fetchToken = (chainId: number, token: Address, signal?: AbortSignal) =>
  get(`/v0/tokens/${selector(chainId, token)}`, single(tokenSchema), signal).then((r) => r.data)

const priceSchema = z.object({ price: z.number().nullable(), timestamp: z.union([z.string(), z.number()]).optional() })
/** Resolves to null for tokens the API does not price (404) instead of failing. */
export const fetchTokenPrice = (chainId: number, token: Address, signal?: AbortSignal) =>
  get(`/v0/tokens/${selector(chainId, token)}/price`, single(priceSchema), signal)
    .then((r) => r.data.price)
    .catch((error) => {
      if (error instanceof MorphoApiError && error.status === 404) return null
      throw error
    })

const blueUserPositionSchema = z.object({
  chain_id: z.number(),
  market_id: hex,
  supply_shares: bigint,
  borrow_shares: bigint,
  collateral_assets: bigint,
})
export type ApiBluePosition = z.infer<typeof blueUserPositionSchema>
export const fetchUserBluePositions = (user: Address, signal?: AbortSignal) =>
  getPages(`/v0/blue/users/${user}/positions`, {}, blueUserPositionSchema, signal, 100)

const vaultUserPositionSchema = z.object({
  chain_id: z.number(),
  vault_address: address,
  shares: bigint,
  assets: bigint,
})
export type ApiVaultPosition = z.infer<typeof vaultUserPositionSchema> & { version: VaultVersion }

export async function fetchUserVaultPositionsByVersion(version: VaultVersion, user: Address, signal?: AbortSignal) {
  const { rows, partial } = await getPages(`/v0/vaults-${version}/users/${user}/positions`, {}, vaultUserPositionSchema, signal, 100)
  return { rows: rows.map((p) => ({ ...p, version })), partial }
}

const curatorSchema = z.object({
  curator_id: z.string(),
  name: z.string(),
  image_url: z.string().nullable().optional(),
  verified: z.boolean().optional(),
  addresses: z.array(z.object({ chain_id: z.number(), curator_address: address })),
})
export type ApiCurator = z.infer<typeof curatorSchema>
export const fetchCurators = (signal?: AbortSignal) => getPages('/v0/curators', {}, curatorSchema, signal)

// ---- History & detail endpoints ---------------------------------------------------------------

/** History windows accepted by the Read API (`lookback`); resolution is hourly up to 7d, daily to 90d, weekly beyond. */
export type HistoryLookback = 'one_day' | 'seven_days' | 'thirty_days' | 'ninety_days' | 'one_year' | 'inception'

const marketStatePointSchema = z.object({
  timestamp: z.number(),
  total_supply_assets: bigint,
  total_borrow_assets: bigint,
  total_collateral_assets: optionalBigint,
})
const marketApyPointSchema = z.object({ timestamp: z.number(), supply_apy: z.number().nullable(), borrow_apy: z.number().nullable() })
const history = <T extends z.ZodType>(item: T) => z.object({ data: z.array(item) })

export type MarketHistoryPoint = {
  timestamp: number
  supplyAssets?: bigint
  borrowAssets?: bigint
  collateralAssets?: bigint
  supplyApy?: number | null
  borrowApy?: number | null
}

export const fetchMarketStateHistory = (chainId: number, marketId: Hex, lookback: HistoryLookback, signal?: AbortSignal) =>
  get(`/v0/blue/markets/${selector(chainId, marketId)}/state/history?lookback=${lookback}`, history(marketStatePointSchema), signal).then((r) => r.data)

export const fetchMarketApyHistory = (chainId: number, marketId: Hex, lookback: HistoryLookback, signal?: AbortSignal) =>
  get(`/v0/blue/markets/${selector(chainId, marketId)}/apy/history?lookback=${lookback}`, history(marketApyPointSchema), signal).then((r) => r.data)

/** Merges state and APY series by timestamp; either side may be missing. */
export function mergeMarketHistory(
  states: z.infer<typeof marketStatePointSchema>[] | undefined,
  apys: z.infer<typeof marketApyPointSchema>[] | undefined,
): MarketHistoryPoint[] {
  const byTime = new Map<number, MarketHistoryPoint>()
  for (const s of states ?? []) {
    byTime.set(s.timestamp, { timestamp: s.timestamp, supplyAssets: s.total_supply_assets, borrowAssets: s.total_borrow_assets, collateralAssets: s.total_collateral_assets ?? undefined })
  }
  for (const a of apys ?? []) byTime.set(a.timestamp, { ...byTime.get(a.timestamp), timestamp: a.timestamp, supplyApy: a.supply_apy, borrowApy: a.borrow_apy })
  return [...byTime.values()].sort((a, b) => a.timestamp - b.timestamp)
}

const apyWindowsSchema = z.record(z.string(), z.number().nullable())
const marketApyAveragesSchema = z.object({ supply_apy_averages: apyWindowsSchema, borrow_apy_averages: apyWindowsSchema })
export const fetchMarketApyAverages = (chainId: number, marketId: Hex, signal?: AbortSignal) =>
  get(`/v0/blue/markets/${selector(chainId, marketId)}/apy-averages`, single(marketApyAveragesSchema), signal).then((r) => r.data)

const marketLiquidityDetailSchema = z.object({
  market_liquidity: bigint,
  reallocatable_liquidity: bigint,
  borrow_amount_to_target_utilization: optionalBigint,
})
export const fetchMarketLiquidityDetail = (chainId: number, marketId: Hex, signal?: AbortSignal) =>
  get(`/v0/blue/markets/${selector(chainId, marketId)}/liquidity`, single(marketLiquidityDetailSchema), signal).then((r) => r.data)

const publicAllocatorVaultSchema = z.object({ vault_address: address }).loose()
export const fetchPublicAllocatorVaults = (chainId: number, marketId: Hex, signal?: AbortSignal) =>
  get(`/v0/blue/markets/${selector(chainId, marketId)}/public-allocator-vaults`, z.object({ data: z.array(publicAllocatorVaultSchema) }), signal)
    .then((r) => r.data)

const vaultStatePointSchema = z.object({
  timestamp: z.number(),
  total_assets: bigint,
  withdrawable_assets: optionalBigint,
  share_price_ray: optionalBigint,
})
const vaultApyPointSchema = z.object({ timestamp: z.number(), apy: z.number().nullable() })
export type VaultHistoryPoint = { timestamp: number; totalAssets?: bigint; liquidity?: bigint; sharePrice?: bigint; apy?: number | null }

const vaultHistoryBase = (version: VaultVersion, chainId: number, vault: Address) => `${version === 'v1' ? '/v0/vaults-v1' : '/v0/vaults-v2'}/${selector(chainId, vault)}`

export const fetchVaultStateHistory = (version: VaultVersion, chainId: number, vault: Address, lookback: HistoryLookback, signal?: AbortSignal) =>
  get(`${vaultHistoryBase(version, chainId, vault)}/state/history?lookback=${lookback}`, history(vaultStatePointSchema), signal).then((r) => r.data)

export const fetchVaultApyHistory = (version: VaultVersion, chainId: number, vault: Address, lookback: HistoryLookback, signal?: AbortSignal) =>
  get(`${vaultHistoryBase(version, chainId, vault)}/apy/history?lookback=${lookback}`, history(vaultApyPointSchema), signal).then((r) => r.data)

export function mergeVaultHistory(
  states: z.infer<typeof vaultStatePointSchema>[] | undefined,
  apys: z.infer<typeof vaultApyPointSchema>[] | undefined,
): VaultHistoryPoint[] {
  const byTime = new Map<number, VaultHistoryPoint>()
  for (const s of states ?? []) {
    byTime.set(s.timestamp, { timestamp: s.timestamp, totalAssets: s.total_assets, liquidity: s.withdrawable_assets ?? undefined, sharePrice: s.share_price_ray ?? undefined })
  }
  for (const a of apys ?? []) byTime.set(a.timestamp, { ...byTime.get(a.timestamp), timestamp: a.timestamp, apy: a.apy })
  return [...byTime.values()].sort((a, b) => a.timestamp - b.timestamp)
}

const governanceActionSchema = z.object({
  submitted_transaction_hash: hex.nullable().optional(),
  action_type: z.string(),
  executable_at_timestamp: z.number().nullable().optional(),
  parameters: z.record(z.string(), z.unknown()).nullable().optional(),
})
export type GovernanceAction = z.infer<typeof governanceActionSchema>
export const fetchPendingGovernance = (version: VaultVersion, chainId: number, vault: Address, signal?: AbortSignal) =>
  get(`${version === 'v1' ? '/v0/vaults-v1' : '/v0/vaults-v2'}/${selector(chainId, vault)}/pending-governance-actions`, z.object({ data: z.array(governanceActionSchema) }), signal)
    .then((r) => r.data)

const withdrawalOptionsSchema = z.object({
  liquidity_adapter_available_assets: optionalBigint,
  idle_assets: optionalBigint,
  adapter_penalties: z.array(z.object({
    adapter_address: address,
    adapter_kind: z.string(),
    force_deallocatable_assets: bigint,
    penalty_rate_wad: bigint,
  })).optional(),
})
export type WithdrawalOptions = z.infer<typeof withdrawalOptionsSchema>
export const fetchWithdrawalOptions = (chainId: number, vault: Address, signal?: AbortSignal) =>
  get(`/v0/vaults-v2/${selector(chainId, vault)}/withdrawal-options`, single(withdrawalOptionsSchema), signal).then((r) => r.data)

const curatorDetailsSchema = z.object({
  curators: z.array(z.object({
    id: z.string(),
    name: z.string(),
    logo_uri: z.string().nullable().optional(),
    socials: z.array(z.object({ type: z.string(), url: z.string() })).optional(),
  })),
})
export const fetchCuratorDetails = (chainId: number, curator: Address, signal?: AbortSignal) =>
  get(`/v0/curators/${selector(chainId, curator)}/details`, single(curatorDetailsSchema), signal).then((r) => r.data.curators[0] ?? null)
