# Lending Console 重构说明

分支：`refactor/console`
分工：**Claude 负责设计与实现**，**Codex 负责验收**（审查与端到端检查）

## 目标与范围

1. 用紧凑的后台类（admin console）界面，实现 Morpho 主站的基础功能：
   - Vault（MetaMorpho V1 + Vault V2）列表、详情、存款、取款
   - Market 列表、详情，以及六种直接操作：supply、withdraw、supply collateral、withdraw collateral、borrow、repay
   - 跨链持仓 Dashboard，支持 watch 任意地址
2. 集成原有的 ERC-4626 / LitePSM 杠杆引擎，新增 Velora swap 路由，实现可调参数的 leverage / deleverage。
3. **不涉及 Morpho Midnight**：不实现、不引用任何 Midnight 相关的 API、合约或 UI。
4. 使用标准框架与组件，不手写。
5. **旧界面已完全删除**，不保留 `/legacy`。

## 技术栈

| 关注点 | 选型 |
| --- | --- |
| 构建 | Vite + React 19 + TypeScript strict（`tsconfig.app.json` / `tsconfig.sdk.json`） |
| UI | Tailwind CSS v4 + shadcn/ui（Radix），lucide 图标，Geist / Geist Mono 字体 |
| 表格 | TanStack Table v9（`tableFeatures` + sorted/paginated row models） |
| 路由 | react-router v7，按路由 `React.lazy` 拆包 |
| 钱包 | wagmi v2 + RainbowKit（`ConnectButton.Custom`）+ TanStack Query |
| 表单 | react-hook-form + zod |
| 链上数据 | `@morpho-org/blue-sdk(-viem/-wagmi)`，wagmi `useReadContracts` multicall |
| 列表与元数据 | Morpho **REST Read API**（`api.morpho.org/v0`、`/v1`）。GraphQL 于 2027-01-31 下线，代码中已不使用 |
| 交易 | 基础操作直接调用 Morpho / ERC-4626（每步先 simulate）；杠杆走 Bundler3 + GeneralAdapter1（`bundler-sdk-viem`） |
| Swap | Velora（ParaSwap）Augustus v6.2 + Bundler3 `ParaswapAdapter`。calldata 按 Augustus v6.2 ABI 解码校验（仅接受 exact-in 方法，币对、金额、limit、beneficiary 均须匹配），offsets 由 ABI 布局推导（`simulation-sdk` 的静态表对 UniswapV2/V3 有误） |
| 测试 | vitest |

## 设计系统

- 默认暗色（冷调近黑），并支持亮色。主色为单一的 Morpho 蓝（`oklch(0.64 0.18 259)`）。语义色：`success`、`warning`、`destructive`。
- 圆角 `0.375rem`。正文 `text-sm`，表格 `text-xs`，行高约 36px；表头为 11px 全大写字母并加宽字距。
- 所有数字使用 `num` 工具类（`tabular-nums`）。地址与 calldata 使用等宽字体。
- 布局：左侧 12.5rem 可折叠 Sidebar（Overview / Earn / Borrow / Strategies，Settings 在底部）；顶部 12px 高的 Topbar（面包屑、链切换、主题切换、钱包）；内容区最大宽度 1600px。
- 详情页采用 `StatGrid` 指标条 + 左侧信息区 + 右侧 sticky 操作面板（360px）。
- 健康因子配色：≥1.5 为 success，≥1.1 为 warning，其余为 destructive。

## 目录结构

```
app/
  main.tsx, App.tsx            # Providers / 路由（lazy）
  globals.css                  # 设计 token
  components/
    ui/                        # shadcn 生成
    layout/                    # Sidebar、Topbar、ChainSwitcher、WalletButton、ThemeProvider
    data/                      # DataTable(TanStack v9)、display 原子组件（TokenPair、HealthFactor、Stat…）
    filters/                   # 列表工具栏
    tx/                        # AmountInput、Preview(before→after)、TxSteps
    blue/ vault/ leverage/     # 领域组件
  lib/
    morpho-api/                # REST 客户端(zod)、react-query hooks、on-chain multicall hooks、行聚合
    blue/                      # 市场详情数据与六种操作的 planner
    vault/                     # vault 详情数据与 deposit/withdraw planner
    dashboard/                 # 跨链持仓聚合
    tx/useTxFlow.ts            # 统一执行：切链 → 精确 approve(已足额则跳过) → simulate → write → receipt
    leverage/                  # ERC-4626 / PSM 杠杆引擎（原逻辑抽离）+ useLeverageEngine
    swap/                      # Velora 报价客户端 + useSwapEngine
  routes/                      # dashboard、markets、vaults、leverage、settings
sdk/                           # 可发布的纯 TS builder（Bundler3 plan / swap plan）
```

## 杠杆路由

| 路由 | 适用 | Leverage | Deleverage |
| --- | --- | --- | --- |
| ERC-4626 direct | vault.asset == loan token | flash → deposit → supply collateral → borrow（支持 loop、vault-shares flash） | flash → repay → withdraw → redeem |
| ERC-4626 + LitePSM | 例如 USDC → USDS/DAI → sUSDS 等 | 同上，中间经过 PSM sellGem | 自动改走 Swap 路由（未实现 redeem + buyGem） |
| Swap（Velora） | 任意抵押品；也用于 PSM vault 以及只能按申请赎回的 vault（previewRedeem = 0）的退出 | flash loan token → ParaswapAdapter sell → supply collateral → borrow flash 数额 | flash → repay（覆盖则按 shares 全额）→ withdraw 到 adapter → sell → 还 flash |

所有路由的 bundle 都遵循：`setAuthorizationWithSig(true)` →（钱包资金 `transferFrom`）→ flash 回调 → 清扫 loan token 与 collateral 余额到用户 →（自动撤销授权）。签名前会刷新 nonce、快照和报价。

可调参数：钱包投入、杠杆滑杆（按 LLTV 与流动性封顶）、flash 大小与资产类型、目标存入/目标债务、风险上限（最大 LTV、最小 HF）、vault / borrow / swap / repay 各自的滑点、flash buffer、授权期限、自动撤销。

## 验收标准（Codex）

1. `npm run typecheck && npm run build && npm test` 全部通过。
2. 仓库中不存在 legacy 残留：`BundlerApp`、`MarketSelector`、`styles.css`、`/legacy` 路由、GraphQL 调用。
3. 不存在 Midnight 相关代码。
4. 不存在手写的钱包探测、表格排序/分页、弹窗/下拉组件。
5. 资金安全：
   - approve 只授权精确数额。有两处约定的例外：
     - 全额还款按 shares 结算，需要覆盖签名到打包之间累积的利息。钱包 approve 附带 ≤10 bps 缓冲（向下取整），且不超过钱包余额。
     - LitePSM 回调内由 Bundler3 对 wrapper 做交易内临时授权。数额等于本笔卖出总额，并在同一笔交易末尾清零。钱包本身不会产生额外授权。
   - 所有直接调用先 simulate
   - Bundler 计划中 GeneralAdapter1 的余额全部清扫给用户
   - 授权 nonce 在签名前刷新
   - swap 报价在签名前重新获取，且 Augustus 地址经过校验
   - blue-sdk 的 `supplyCollateral` 会原地修改对象，调用前必须先 clone
6. 端到端检查（mock 钱包，不签名）：各页面能渲染真实数据；六种市场操作和 vault 存取款的预览与步骤正确；杠杆工作台的两种路由都能生成可执行 bundle。
