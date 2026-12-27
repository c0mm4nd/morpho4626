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
   fork-verified with the same release gates as Morpho (bounded execution outcomes, accrual, allowance and residue checks).

## Execution consistency for stage 2A

The confirmation binds the wallet, chain, contracts, recipients, operation and amount semantics. Fixed inputs
remain exact unless the protocol caps execution. For capped repayment, Max withdrawal and ERC-4626
`maxWithdraw` truncation, treat the amount as a ceiling and report the actual receipt amount separately.
Aave and Spark settle `min(requested, outstanding debt)`. Another payer can clear part of the debt after
signing. A smaller debit that clears the loan is beneficial. Match the Pool, asset, account and payer in
`Repay`, and the receiver in `Withdraw`. Display the executed amount and the differing request even if the
subsequent revoke is declined. Check the allowance after **every** repayment and request `approve(0)` for any
remainder. Keep the independent revoke available.

Max redeems all shares, withdraws the full Pool supply or settles all debt when funded. A Max sentinel binds
the position or shares and the confirmed approval budget. Its asset estimate can change with accrued interest.
When a vault limits a Max withdrawal, display the original deposit and the lower executable amount before
signing. Recheck the confirmed amount and limits before execution.

Before each signature, rebuild from a fresh block, check feasibility and compare each outcome independently
with the confirmed preview. Do not reset the reference after an approval. Improved or unchanged outcomes pass.
Changes in unrelated balances, liquidity or prices do not require confirmation if funds and liquidity still
suffice. Stop and request a new confirmation when any limit fails. Compute allowed losses in base units,
rounding down.

| Derived outcome | Maximum deterioration |
|---|---|
| Shares minted or burned | 1 bp fewer received or 1 bp more spent |
| Assets received or redeemable for newly minted shares | 1 bp less |
| Existing debt or cost to repay all | Interest only, at most 10 bps of the confirmed existing balance or repayment cost |
| New principal | Exactly the confirmed input |
| New borrowing charges | New fees: no increase allowed |
| Health factor after the action | 1 bp relative decline. Crossing below 1.05 requires explicit risk acceptance. Below 1.0 is blocked. |

Recompute share and tick rounding at the fresh index. Bind the borrow amount and any new fee
independently, including the Fluid fee rate. Only the existing debt can fund the 10 bps allowance.
When the next call is available, simulate the approval and operation together with `eth_simulateV1`.
Try each endpoint independently until one returns a simulation. A simulated revert stops execution.
Only a numeric JSON-RPC error code `-32601` from every endpoint permits fallback. Keep the protocol
checks and mandatory simulation after approval on this path. If no simulation succeeds, any other
error, including a message without a numeric code, stops execution before granting the allowance.
After success, re-read all recovery allowances and discard confirmed zero balances. Recheck before revoking.

For ERC-4626, display the minted or burned shares, their immediate redemption quote and the remaining deposit
value at the same block. Use `previewDeposit`, `previewWithdraw` and `previewRedeem`. Warn at a rounding loss
of 0.1% and block at 1% with an amount-too-small explanation. Zero output is blocked.

Where available, non-EVC vaults use [Bundler3 GeneralAdapter1](https://github.com/morpho-org/bundler3/blob/main/src/adapters/GeneralAdapter1.sol).
Derive `maxSharePriceE27` for `erc4626Deposit` and `minSharePriceE27` for `erc4626Redeem` and `erc4626Withdraw`
from the confirmed integer bounds. Keep the limit fixed through signing and inclusion. Approve GA1 for the
exact transfer only. Transfer underlying for deposits or shares for exits, send proceeds to the wallet and
return all unburned shares in the same bundle. EVC batches and chains without GA1 disclose the absence of
on-chain slippage protection and retain the pre-signature checks.

For Morpho Blue actions and all three leverage routes, compare borrow shares and collateral with the
position the user confirmed. Read both together at the latest block after the final Velora quote and
calldata or ERC-4626 / LitePSM previews have completed, before the first signature. Apply the same
check after simulations for approvals and direct transactions. If either value changed, stop and ask
for a new confirmation. Interest accrual alone does not change borrow shares.

**A full exit must repay all debt or revert the entire bundle (P2-2 closed).** Keep the quoted swap
or redemption size fixed during signing. If the same account borrows again after signing, the flash
loan buffer may cover the new debt too. In that case the exit may settle with zero borrow shares and
zero collateral. If the buffer is insufficient, the bundle must revert. An exit with residual debt
must never settle. No on-chain equality check against the confirmed borrow shares is required.

The last repayment uses
[GA1's live share lookup](https://github.com/morpho-org/bundler3/blob/main/src/adapters/GeneralAdapter1.sol#L240-L264)
with zero assets, maximum shares and a price cap derived from the preview and repayment slippage.
This includes exits that keep collateral and LitePSM positions sold through Velora. If the position
starts debt-free, withdraw all collateral to enforce Morpho's health check, then return unsold collateral
to the position in the same bundle.

### Stage 2 Max repayment

This policy covers Aave, Spark, Lista, Euler, Fluid and Morpho Blue. K is the confirmed spending
limit in token base units, including up to 10 bps for interest and capped at the wallet balance.
Only a fixed pull with its own signed amount can reuse an equal approval.

- **Atomic wallets** simulate and sign `approve(0) → approve(K) → repay(MAX) → approve(0)` in
  one required atomic batch. Never retry a failed batch as separate transactions.
- **Ordinary EOAs** always send a fresh `approve(0)` followed by a fresh `approve(K)`, even when
  the previous allowance was zero or exactly K. Wait for each receipt and verify the allowance.
  Simulate repayment, recheck the confirmed position and read the latest on-chain allowance again
  immediately before requesting the repayment signature. Stop if the position changed, the allowance
  differs from K in either direction or a check fails. After settlement, revoke any remainder and
  verify zero. Keep a standalone revoke available if the flow stops after approval.
- **Tell users** that the app checks for external changes before signing. It cannot protect users who
  change the same approval elsewhere between transactions. A reverted repayment leaves the earlier
  approval in place.

Use each protocol's full repayment operation. With the allowance still at K, the entire payment
reverts if settling the confirmed debt costs more than K. Aave, Spark and Euler use `uint256.max`,
and Fluid T1 uses `int256.min`. The direct Lista and Morpho Blue interfaces take all confirmed
borrow shares. Interest raises the cost of those shares. A separate loan after signing can add
shares outside the signed payment, so the EOA flow checks the receipt block for remaining debt
before reporting full repayment.

Stage 3 leveraged full exits still require an atomic wallet or EVC batch under the
[route review](STAGE3_LEVERAGE_DESIGN.md#s3b-budget). The EOA repayment path cannot execute a leveraged exit.

Run the [EOA fork tests](../scripts/stage2/repayment.fork.test.ts) on a separate clean Ethereum
Osaka Anvil fork at block 26717329 on loopback port 19963. For the complete regression, start
the [two stage 3 forks](STAGE3_LEVERAGE_DESIGN.md#s3b-budget) on ports 19943 and 19953 as well.

```sh
export OSAKA_REPAY=1 OSAKA_EULER=1 OSAKA_POOL=1
npm run typecheck && npm run build && npm test
```

### Approval and cleanup rules

For every change between two nonzero
amounts, confirm a zero allowance first. Apply this rule to every token, including unknown tokens.
The extra transaction for tokens such as WETH and USDC that allow direct replacement is an accepted
trade-off for compatibility with USDT and other tokens that require a reset (P3-1).
Verify the exact grant after its receipt. After execution, check even reused grants and revoke any remainder.

GeneralAdapter1's existing ERC-20 allowances to Morpho are protocol-level settings. GA1 holds no user
funds between transactions, so these standing allowances are excluded from user allowance cleanup.
Wallet allowances and temporary approvals made for the transaction (including ParaswapAdapter → Augustus)
must return to zero. The bundle must also leave zero tokens from this transaction in any adapter.

GA1 rounds the deposit price up. Some adjacent integer share counts are indistinguishable at E27 precision.
Tighten the price by one tick if the first excluded count would pass. The displayed minimum is
`ceil(assets × 10^27 / maxSharePriceE27)` using the final calldata price. It may require a few additional
share units and must never relax the confirmed minimum.

Neither GA1 nor Bundler3 historical balances belong to the user. Exclude them from every quote and earnings
calculation. On a partial withdrawal, GA1 can burn fewer shares after signing. A fixed refund can strand the
difference, and GA1 has no transfer-by-balance-delta instruction. Keep the same-bundle sweep and report
only `shares transferred in − shares burned` as the user's refund. Compare it with the actual transfer back
and label any excess as historical adapter balance.

Pool borrows and fixed withdrawals use exact asset amounts. Pool calls have no user-supplied HF bound.
Prices and indexes can still change between signing and inclusion. A frozen, active, unpaused reserve allows
repayment, withdrawal and contract-permitted collateral changes. Freeze blocks supply and borrowing. Follow
the deployed Pool revision for isolation and siloed borrowing. If unknown, show an advisory and rely on
simulation while retaining the independent health and debt limits.

Read residual ERC-20 allowances separately from the action preview for every protocol. Offer a zero approval
even when the position cannot be read, trading is paused or the EVC is locked. Retain the wallet, token,
spender and chain checks. Clean up any remaining repayment approval after settlement.

## Stage 2B market actions

Use the 2A signature and outcome checks above for each market. All plan inputs come from one pinned block.
Authorization, chain, wallet, calldata, receiver, debt principal and outcomes are checked again after approval.
Pre-sign checks cannot enforce a price or health bound at inclusion unless the protocol enforces that bound.

- [Lista Moolah](https://github.com/lista-dao/moolah/blob/master/src/moolah/Moolah.sol) uses Blue market calls
  with Moolah's own rate model, `getPrice` and `minLoan`. Check the resulting supply and nonzero debt rounded
  down. Check pause, whitelist and supply blacklist. Broker and fixed-term markets stay read-only.
  Provider-controlled collateral must use Lista's provider. Eligible wallets can supply directly or use a vault.
- [Euler EVC](https://github.com/euler-xyz/ethereum-vault-connector/blob/master/src/EthereumVaultConnector.sol)
  authenticates the wallet and its XOR-derived sub-account. Verify factory proxies, prefix owner, lockdown,
  controller and operator status for the wallet and batch participants. Never grant an operator permission.
  In `batchSimulation`, append an AccountLens read and reject failed account or vault status checks.
  Use liquidation collateral divided by liquidation liability. Before a required funding approval the preview
  uses current liquidity as a conservative bound. Simulate the funded batch before signing it. Repayment uses
  wallet funds and full repayment calls [disableController on the EVK vault](https://github.com/euler-xyz/euler-vault-kit/blob/master/src/EVault/modules/RiskManager.sol).
- [Fluid T1](https://github.com/Instadapp/fluid-contracts-public/blob/main/contracts/protocols/vault/vaultT1/coreModule/main.sol)
  uses wallet-owned positions, signed deltas and int256 minimum for full exits. Verify vault identity via the
  [resolver](https://github.com/Instadapp/fluid-contracts-public/blob/main/contracts/periphery/resolvers/vault/main.sol).
  Use the resolver's gap-adjusted withdrawable amount, available borrowing after caps, minimum borrowing,
  operate collateral factor, liquidation maximum and independently verified liquidation price × LT.
  Check each underlying amount against the [Liquidity minimum](https://etherscan.io/address/0xbabdde2060797e135b79616920ca350ad7c88e94#code)
  before requesting approval. Error 11024 applies to all four directions. An explicit token exponent overrides
  the decimal-based minimum. Apply the same check to fToken deposits and withdrawals.
  Only ERC-20 pairs are enabled. Native payments require separate value and refund handling. T2–T4 stay read-only.

See [fork results and transaction records](MULTI_PROTOCOL_2B_FORK.md).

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
