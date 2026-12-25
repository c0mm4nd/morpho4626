# Morpho Console 重构计划

> 执行者：Codex（全部代码实现）· 审查者：Claude（指挥、验收）
> 分支：`refactor/console`

## 目标

1. 用紧凑的后台类（admin console）界面，实现 Morpho 主站的基础功能：
   - Vault（MetaMorpho）列表 / 详情 / 存款 / 取款
   - Market 列表 / 详情 / 直接 supply(lend) / withdraw / supply collateral / withdraw collateral / borrow / repay
   - 用户持仓总览（vault 持仓 + market 持仓、健康度、LTV、清算价）
2. 把现有的 ERC-4626 / LitePSM 杠杆能力（`app/depositFunding.ts`、`sdk/morphoBundlerOfficial.ts`、`app/BundlerApp.tsx` 中的策略逻辑）抽象为**可组合的路由适配器**，并新增 swap（Bundler3 官方 ParaswapAdapter + Velora/ParaSwap API 报价），提供可自定义参数的 leverage / deleverage。
3. **不碰 Morpho Midnight**：不实现、不引用任何 Midnight 相关的合约、API 或 UI。
4. **尽量用标准框架和组件，不要手写**。

## 技术栈（定死，不要换）

| 关注点 | 选型 |
| --- | --- |
| 构建 | Vite + React 19 + TypeScript strict（保留） |
| 样式/组件 | Tailwind CSS v4 + shadcn/ui（Radix）。紧凑密度：`text-sm`/`text-xs`，表格行高 ≈ 32px，暗色优先、支持亮色 |
| 表格 | `@tanstack/react-table`（排序、过滤、分页），配合 shadcn `Table` |
| 路由 | `react-router` v7（data/declarative 模式均可，统一即可） |
| 钱包 | `wagmi` v2 + `viem` + `@tanstack/react-query` + `@rainbow-me/rainbowkit` |
| 表单 | `react-hook-form` + `zod` + shadcn `Form` |
| 链上读取 | `@morpho-org/blue-sdk-wagmi`（`useMarket`、`usePosition`、`useVault`、`useToken`、`useHolding` 等） + `@morpho-org/blue-sdk-viem` |
| 列表/元数据 | Morpho Blue API GraphQL（`BLUE_API_GRAPHQL_URL`），用 react-query 拉取，`graphql-request` 或直接 `fetch` |
| 交易构建 | `@morpho-org/bundler-sdk-viem` + `@morpho-org/simulation-sdk`（`setupBundle` / `populateBundle` / `finalizeBundle` / `encodeBundle`）优先；现有自研 plan builder 仅用于 SDK 无法覆盖的杠杆路径 |
| 通知 | shadcn `sonner` |
| 数字格式 | `@morpho-org/morpho-ts` 的 `format`，不要自己写一堆 formatXXX |
| 测试 | `vitest`（纯逻辑单测：路由报价、杠杆 sizing、plan 生成） |

禁止：手写 CSS 组件库、手写钱包连接逻辑（EIP-1193 provider 探测等）、手写表格排序分页、手写弹窗/下拉/tabs。

## 目标目录结构

```
app/
  main.tsx                 # Providers: Wagmi, Query, RainbowKit, Router, Theme, Toaster
  routes/                  # 页面
    dashboard.tsx          # 我的持仓
    vaults/index.tsx       # vault 列表
    vaults/$address.tsx    # vault 详情 + 存取面板
    markets/index.tsx      # market 列表
    markets/$id.tsx        # market 详情 + 操作面板 (supply/withdraw/collateral/borrow/repay)
    strategies/leverage.tsx    # 杠杆 / 去杠杆工作台
    settings.tsx           # 自定义路由（PSM 等）、RPC、滑点默认值
  components/
    ui/                    # shadcn 生成的组件（不手改样式逻辑）
    layout/                # Sidebar、Topbar、ChainSwitcher
    tx/                    # 交易预览、步骤（签名/approve/发送）、结果
  lib/
    wagmi.ts               # chains & transports
    morpho-api/            # GraphQL 查询 + hooks
    tx/                    # 基础操作的 bundle 构建（基于 bundler-sdk-viem）
    leverage/
      routes/              # 路由适配器（见下）
        types.ts
        erc4626.ts
        litePsm.ts
        paraswap.ts
      planner.ts           # 组合路由 -> 杠杆/去杠杆 action plan
      sizing.ts            # 从 BundlerApp.tsx 抽出的 sizing / 风险约束 / 自动杠杆搜索
sdk/                       # 保留，作为可发布的纯 TS 库；可重构但需保持导出可用
```

## 路由适配器抽象（leverage 核心）

杠杆 = 闪电贷 loan token → 经过一条或多条"路由"换成 collateral → supply collateral → borrow 还闪电贷。
去杠杆 = 闪电贷 loan token → repay → withdraw collateral → 经路由换回 loan token → 还闪电贷。

```ts
interface RouteAdapter {
  id: 'erc4626' | 'litePsm' | 'paraswap' | string
  // 是否能处理 tokenIn -> tokenOut
  supports(ctx: RouteContext, tokenIn: Address, tokenOut: Address): boolean
  // 报价（exact-in 与 exact-out 至少实现 exact-in；需要 minOut/maxIn 保护）
  quote(ctx, req: { tokenIn; tokenOut; amount; side: 'exactIn' | 'exactOut'; slippageBps }): Promise<RouteQuote>
  // 生成 Bundler3 action（BundlerAction 或 rawCall），资金在 GeneralAdapter1 内流转
  buildActions(ctx, quote: RouteQuote, recipient: Address): BundlerExecutionAction[]
}
```

- `erc4626`：deposit/redeem/withdraw/mint（复用 `computeMin/MaxSharePriceE27` 保护）
- `litePsm`：现有 sellGem/buyGem 逻辑（含 tin/tout/to18ConversionFactor），保留用户自定义路由（localStorage）
- `paraswap`：Velora API 报价 + Bundler3 `ParaswapAdapter`（`paraswapBuy` / `paraswapSell`，bundler-sdk-viem 已支持），需要 slippage 与 augustus 校验
- 路由可串联：如 `USDC --litePsm--> USDS --erc4626--> sUSDS`，或 `USDC --paraswap--> X --erc4626--> vaultX`
- 路由搜索：先给出自动推荐（direct 4626 > PSM+4626 > paraswap(+4626)），用户可在 UI 中手动覆盖每一跳

### 杠杆工作台可调参数

- 目标：杠杆倍数 / 目标 LTV / 目标健康因子 / 目标借款额（四选一，互相联动显示）
- 钱包投入资产与数量
- 闪电贷资产类型（loan token / vault shares，沿用现有 `DepositFlashAssetKind` / `RedeemFlashAssetKind`）
- 闪电贷流动性不足时的 loop 模式（沿用现有逻辑）
- 每跳滑点、借款滑点 bps
- Auto revoke 授权（默认开启）
- 风险约束（最大 LTV、最小 HF、最大利用率），沿用现有 `DepositRiskConstraints`
- 预览：前后对比的 collateral / debt / LTV / HF / 清算价 / 净 APY，action 列表，原始 calldata（可折叠）

## 交易执行通用流程

`components/tx/TxFlow`：统一展示步骤列表（ERC20 approve / Permit2 / Morpho `setAuthorizationWithSig` 签名 / 发送 bundle / 等待回执），用 bundler-sdk-viem 的 requirements 产出步骤；支持 simulate（`eth_call` / `simulation-sdk`）失败时提示。

## 分期（每期结束都必须 `npm run typecheck && npm run build && npm test` 通过并提交 commit）

### Phase 1 — 基础设施 + 逻辑抽离
- 安装并配置 Tailwind v4、shadcn/ui（`components.json`）、wagmi/RainbowKit、react-query、react-router、vitest
- 布局：左侧可折叠 Sidebar（Dashboard / Vaults / Markets / Leverage / Settings），顶部 Chain 切换 + 连接钱包 + 主题切换
- 将 `BundlerApp.tsx` 中的纯逻辑（sizing、风险约束、自动杠杆搜索、redeem/deposit plan 预览、PSM 自定义路由存储等）抽到 `app/lib/leverage/*`，**行为不变**，为其补 vitest 单测
- 旧界面暂时保留在 `/legacy` 路由，确保仍能运行（Phase 5 删除）
- 删除手写 provider 探测，旧界面改为从 wagmi 获取 walletClient/publicClient

### Phase 2 — 浏览与持仓
- Vaults 列表/详情、Markets 列表/详情（API + 链上），TanStack Table，可按链、资产、搜索过滤
- Dashboard：当前地址的 vault 持仓、market 持仓（supply / collateral / borrow / HF）

### Phase 3 — 基础操作
- Vault：deposit / withdraw（含 max）
- Market：supply / withdraw / supplyCollateral / withdrawCollateral / borrow / repay（含 repay max by shares）
- 使用 bundler-sdk-viem 构建，统一 TxFlow；每个操作显示前后持仓预览

### Phase 4 — 杠杆 / 去杠杆
- 实现 RouteAdapter（erc4626、litePsm、paraswap）与 planner；迁移现有 deposit/redeem 逻辑到新 planner
- Leverage 工作台 UI（见上方参数），并在 market 详情页提供入口（预填 market）
- 单测覆盖：路由串联报价、sizing、loop 迭代、plan action 序列

### Phase 5 — 收尾
- 删除 `/legacy` 与 `BundlerApp.tsx`、旧 `styles.css`、`MarketSelector.tsx`
- 更新 README（新功能、架构、安全模型）
- 清理无用依赖与 `sdk/morphoBundler.ts`（若已无引用）
