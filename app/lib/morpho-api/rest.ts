import { getAddress, type Address, type Hex } from 'viem'
import { z } from 'zod'

// Morpho Read API (REST). The GraphQL API is retired on 2027-01-31, so every read goes through here.
export const MORPHO_API_URL = 'https://api.morpho.org'

const address = z.string().transform((value) => getAddress(value))
const hex = z.string().regex(/^0x[0-9a-fA-F]*$/).transform((value) => value as Hex)
const bigint = z.union([z.string(), z.number()]).transform((value) => BigInt(value))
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
async function getAll<T extends z.ZodType>(path: string, params: Record<string, string>, item: T, signal?: AbortSignal, limit = 1000) {
  const items: z.infer<T>[] = []
  let cursor: string | null | undefined
  do {
    const query = new URLSearchParams({ ...params, limit: String(limit), ...(cursor ? { cursor } : {}) })
    const result = await get(`${path}?${query}`, page(item), signal)
    items.push(...result.data)
    cursor = result.cursor
  } while (cursor)
  return items
}

export const selector = (chainId: number, id: string) => `${chainId}:${id}`

const marketSchema = z.object({
  chain_id: z.number(),
  market_id: hex,
  loan_token: address,
  collateral_token: address,
  oracle_address: address,
  irm_address: address,
  lltv_wad: bigint,
  creation_timestamp: z.number(),
})
export type ApiMarket = z.infer<typeof marketSchema>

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
  management_fee_wad: optionalBigint,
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
  createdAt: number
}

export async function fetchListedVaults(chainId: number, signal?: AbortSignal): Promise<ApiVault[]> {
  const params = { chain_id: String(chainId), listed: 'true' }
  const [v1, v2] = await Promise.all([
    getAll('/v0/vaults-v1', params, vaultV1Schema, signal),
    getAll('/v0/vaults-v2', params, vaultV2Schema, signal),
  ])
  // The vault list routes ignore `chain_id` when `listed=true`, so filter client-side.
  return [
    ...v1.map((vault) => toVault('v1', vault)),
    ...v2.map((vault) => toVault('v2', { ...vault, guardian: null })),
  ].filter((vault) => vault.chainId === chainId)
}

function toVault(version: VaultVersion, vault: z.infer<typeof vaultV1Schema> & { management_fee_wad?: bigint | null }): ApiVault {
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
  getAll(`/v0/blue/users/${user}/positions`, {}, blueUserPositionSchema, signal, 100)

const vaultUserPositionSchema = z.object({
  chain_id: z.number(),
  vault_address: address,
  shares: bigint,
  assets: bigint,
})
export type ApiVaultPosition = z.infer<typeof vaultUserPositionSchema> & { version: VaultVersion }

export async function fetchUserVaultPositions(user: Address, signal?: AbortSignal): Promise<ApiVaultPosition[]> {
  const [v1, v2] = await Promise.all([
    getAll(`/v0/vaults-v1/users/${user}/positions`, {}, vaultUserPositionSchema, signal, 100),
    getAll(`/v0/vaults-v2/users/${user}/positions`, {}, vaultUserPositionSchema, signal, 100),
  ])
  return [...v1.map((p) => ({ ...p, version: 'v1' as const })), ...v2.map((p) => ({ ...p, version: 'v2' as const }))]
}

const curatorSchema = z.object({
  curator_id: z.string(),
  name: z.string(),
  image_url: z.string().nullable().optional(),
  verified: z.boolean().optional(),
  addresses: z.array(z.object({ chain_id: z.number(), curator_address: address })),
})
export type ApiCurator = z.infer<typeof curatorSchema>
export const fetchCurators = (signal?: AbortSignal) => getAll('/v0/curators', {}, curatorSchema, signal)
