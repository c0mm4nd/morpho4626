# Lending Console

Lending Console 汇总 Morpho、Aave、Spark、Lista、Fluid 和 Euler 的市场、金库与跨链持仓。可在支持的市场存取、借贷或调整杠杆。网络菜单中的 Read-only 表示该链仅支持查询和撤销已有 ERC-20 授权。详见[覆盖与验证记录](docs/NETWORKS.md)。

在线部署地址：<https://morpho4626.web3resear.ch>

> 研究与运维工具，未经审计。主网使用前请自行评估风险。

## 功能

| 页面 | 能力 |
| --- | --- |
| Dashboard | 跨链汇总持仓：vault 存款、market supply、collateral、债务、最低健康因子。可连接钱包查看，也可 watch 任意地址 |
| Vaults | 跨协议存款产品和金库列表（TVL、24h APY、curator、费率）；详情页展示市场分配、APY 窗口，可 ERC-4626 deposit / withdraw / redeem |
| Markets | 借贷市场列表（规模、流动性、利用率、APY）；详情页可 supply、withdraw、增减抵押、borrow、repay（MAX 时按 shares 操作，不留尘额），并显示操作前后的仓位对比 |
| Leverage | 单笔交易完成加杠杆、去杠杆或完全退出。支持部分 Aave、Spark、Euler、Fluid 市场。Morpho 支持三种路由：**ERC-4626 direct**、**ERC-4626 + LitePSM**、**Velora swap**（任意抵押品）。flash 大小与资产类型、滑点、风险上限、loop 模式、自动撤销授权均可调 |
| Settings | 按链配置自定义 RPC；管理 LitePSM 自定义路由（添加前会在链上校验 wrapper） |

暂不涉及 Morpho Midnight。

## 技术栈

Vite、React 19、TypeScript、Tailwind CSS v4、shadcn/ui、TanStack Table / Query、react-router、react-hook-form + zod、wagmi + RainbowKit、`@morpho-org/*` SDK，以及 Velora（ParaSwap）API。

数据来源：

- 列表与元数据来自 Morpho REST Read API、AaveKit、Euler V3、Fluid、Lista 和 Spark 官方注册表。
- 实时状态通过 wagmi multicall 从链上读取。

## 快速开始

```bash
npm install
cp .env.example .env    # 可选：VITE_WALLETCONNECT_PROJECT_ID
npm run dev
```

```bash
npm run typecheck       # app + sdk
npm test                # vitest
npm run build           # dist/sdk + dist/web
```

## Morpho 操作的安全模型

- **基础操作**：直接调用 Morpho Blue 与 ERC-4626 合约。approve 只授权精确数额，已足额时跳过。每次调用前先 `simulateContract`。
- **杠杆操作**：一笔 Bundler3 交易完成。临时授权对象是 Morpho 官方的 `GeneralAdapter1`，通过 `setAuthorizationWithSig` 离线签名；默认在同一笔交易末尾撤销授权。
- **签名前刷新**：重新读取仓位、nonce、vault 报价与 swap 报价。Velora 返回的 Augustus 地址必须是 v6.2。
- **余额清扫**：bundle 结束时，把 GeneralAdapter1 上剩余的 loan token 和 collateral 全部转回用户。
- **局限**：预览不能保证链上结果。利率、预言机价格、流动性与 swap 路由都可能在签名之后、打包之前发生变化，滑点参数就是用来限定这类变化的最坏情况。

## 仓库结构

参见 [`docs/REFACTOR_PLAN.md`](docs/REFACTOR_PLAN.md)。要点：

- `app/lib/leverage`：ERC-4626 / PSM 杠杆引擎
- `app/lib/swap` 与 `sdk/morphoSwapLeverage.ts`：swap 路由
- `app/lib/tx/useTxFlow.ts`：统一的交易执行流程
- `sdk/`：可单独发布的 builder

## 许可证

MIT
