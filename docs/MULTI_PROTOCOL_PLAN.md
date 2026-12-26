# Multi-protocol integration plan

Goal: add Aave v3, Spark (SparkLend + Savings), Lista Lending (Moolah), Fluid and Euler v2 to the console with
the same standards as Morpho: unified tables with a Protocol column and facet, live on-chain state for anything a
transaction depends on, exact approvals, simulation before signing, fresh rebuild + guard before every wallet
request, and Codex acceptance per stage. Midnight stays out of scope.

## Stages (each ends with Codex acceptance; the next starts only after a pass)

1. **Read-only** — markets, earn vaults, positions and health on the Dashboard, detail pages (rates, caps, LTV,
   liquidation parameters, oracle, rewards where available). No wallet writes.
2. **Basic transactions** — supply / withdraw / borrow / repay (and collateral toggles where the protocol has
   them), one protocol at a time, fork-verified.
3. **Leverage / deleverage** — protocol-specific flash sources and swap routes behind the existing leverage UI,
   fork-verified with the same release gates as Morpho (preview = execution, accrual, allowance, residue = 0).

## Unified model

| Concept | Morpho | Lista (Moolah) | Aave v3 / SparkLend | Fluid | Euler v2 |
|---|---|---|---|---|---|
| Borrow market row | isolated market (1 collateral → 1 loan) | isolated market | pool reserve (cross-collateral, one HF per account per pool, e-mode) | T1 vault (collateral → debt); smart col/debt vaults (T2–T4) read-only | EVK liability vault + accepted collaterals (pair rows) |
| Earn row | MetaMorpho V1 / Vault V2 | Moolah vaults | aToken supply (reserve) | fToken (ERC-4626) | EVK vault supply, Euler Earn |
| Position | per market | per market | per pool (aggregate HF) | per vault NFT | per EVC sub-account |
| Source of truth for txs | Morpho contract | Moolah contract | Pool + PoolDataProvider | Resolvers + vault contract | Lens + vault/EVC |

New app types (`app/lib/protocols/types.ts`): `ProtocolId`, `LendingRow` (borrow-side), `EarnRow`, `PositionRow`
with `{ protocol, chainId, id, href, loan, collaterals, supplyApy, borrowApy, supplyUsd, borrowUsd,
liquidityUsd, maxLtv, liquidationLtv, rewards, data: loading|ready|missing }`. Morpho rows map into these.
Each protocol implements an adapter: `useLendingRows(chains)`, `useEarnRows(chains)`, `usePositions(user)`.

## Data sources (official only; transaction-critical values always re-read on-chain)

- **Aave v3**: AaveKit `@aave/client@0.17` (v3 line; the 4.x+ line is Aave v4) over the AaveKit GraphQL API
  (`api.v3.aave.com`, CORS `*`), markets per chain (Core, Prime/Lido, EtherFi, Horizon…). Writes: Pool contract
  (`supply`, `withdraw`, `borrow`, `repay`, `setUserUseReserveAsCollateral`) with health simulated from on-chain
  reserve data.
- **SparkLend**: only contracts returned on-chain by the official PoolAddressesProvider
  `0x02C3eA4e34C0cBd694D2adFa2c690EECbC1793eE` (Pool `0xC13e…E987`, PoolDataProvider `0xFc21…cb0cb`, Oracle
  `0x8105…cFD9`); rates/caps from `getReserveData`/`getReserveConfigurationData`; math via `@aave/math-utils`.
  The UiPoolDataProvider address is not confirmed by an official source, so it is not used.
- **Spark Savings**: sUSDS / sUSDC ERC-4626 vaults from `sparkdotfi/spark-address-registry` (Ethereum, Base,
  Arbitrum, Optimism, Unichain) → Earn rows, reusing the ERC-4626 vault flow.
- **Lista Lending (Moolah)**: Morpho Blue fork on BNB Chain (56) and Ethereum. Immutable market params from
  `api.lista.org/api/moolah/allMarkets` (CORS `*`), live totals from the Moolah contract (addresses from the
  official Smart Contract tables, not the SDK address book). Reuses blue-sdk math where the ABI matches; Lista's
  minimum loan floor is enforced explicitly. Requires adding BNB Chain.
- **Fluid**: REST `api.fluid.instadapp.io/v2` (lending tokens, borrowing vaults; CORS allows our origin) for lists;
  Lending/Vault resolvers on-chain for positions and anything signed.
- **Euler v2**: `@eulerxyz/euler-v2-sdk` + Data API V3 (`v3.euler.finance`, CORS `*`) for lists/positions; lens
  contracts (VaultLens/AccountLens) for transaction-critical reads; EVC batches for writes.

## Stage 3 notes (leverage, to be designed per protocol after stage 2)

- Aave/Spark: flash (Morpho free flash via Bundler3 where available, else Pool flashLoanSimple and its premium) →
  swap (ParaswapAdapter) → `supply(onBehalfOf=user)` → `borrow` via credit delegation
  (`delegationWithSig`, exact amount) → repay flash. Deleverage via the reverse with aToken permit.
- Euler: EVC batch with deferred liquidity checks (borrow → swap via Euler Swapper/SwapVerifier → deposit), no
  flash loan needed.
- Fluid: vault `operate` with Fluid's own flash/DEX paths; to be researched.
- Lista: no Bundler3 on BNB Chain; Moolah flash loans + Lista's broker/provider contracts; to be researched.

## UI

Markets / Vaults / Dashboard gain a Protocol column and facet (like Chain). Detail routes for other protocols:
`/lend/:protocol/:chainId/:id` (borrow side) and `/earn/:protocol/:chainId/:id`. Morpho routes are unchanged.
Protocol-specific concepts (e-mode, isolation mode, EVC sub-accounts, Fluid NFT positions, Lista loan floor) are
shown on their detail pages, never silently flattened.
