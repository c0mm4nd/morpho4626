# Lending Console 网络覆盖与验证

2026-12-27 对照 `96a5b2f`。网络从 16 条增加到 29 条。下表记录官方接口和注册表的当日快照。新增的 13 条链只读，唯一例外是撤销已有 ERC-20 授权。原有 16 条链保留基线交易范围，仍按具体产品、路径和钱包能力判断。

Aave 列为各池供应储备数之和。Euler 列为 EVK / Earn 接口返回的总数，Fluid 列为借贷市场 / fToken 数，Morpho 列为已收录的 Blue 市场 / V1 金库 / V2 金库数。Spark Savings 包含桥接产品和 Vault V2。✓ 表示已确认覆盖。Morpho 列的 – 表示无 API 索引，其余列的 – 表示未启用。前端还会按产品条件和规模过滤，表中数量不等于默认可见行数。

| 网络 | ID | Aave | SparkLend | Spark Savings | Euler | Fluid | Lista | Morpho |
|---|---:|---:|---:|---:|---:|---:|---:|---:|
| Ethereum | 1 | 95 | ✓ | 6 | 297/12 | 120/6 | ✓ | 362/45/125 |
| OP Mainnet | 10 | 14 | – | 2 | – | – | – | 10/1/2 |
| BNB Smart Chain | 56 | 8 | – | – | 93/1 | 28/5 | ✓ | – |
| Gnosis (只读) | 100 | 9 | 9 | – | – | – | – | – |
| Unichain | 130 | – | – | 2 | 26/0 | – | – | 4/2/0 |
| Polygon | 137 | 21 | – | – | – | 20/6 | – | 15/4/2 |
| Monad | 143 | 14 | – | – | 106/10 | – | – | 76/1/21 |
| Sonic (只读) | 146 | 4 | – | – | – | – | – | – |
| X Layer | 196 | 13 | – | 3 | – | – | – | 17/0/5 |
| ZKsync Era (只读) | 324 | 8 | – | – | – | – | – | – |
| World Chain | 480 | – | – | – | – | – | – | 0/0/0* |
| Stable | 988 | – | – | – | – | – | – | 4/0/3 |
| HyperEVM | 999 | – | – | – | 30/1 | – | – | 48/8/8 |
| Metis (只读) | 1088 | 5 | – | – | – | – | – | – |
| Soneium (只读) | 1868 | 3 | – | – | – | – | – | – |
| Tempo | 4217 | – | – | – | – | – | – | 3/0/4 |
| MegaETH (只读) | 4326 | 9 | – | – | – | – | – | – |
| Robinhood Chain | 4663 | – | – | 1 | – | – | ✓ | 24/0/4 |
| Mantle (只读) | 5000 | 10 | – | – | – | – | – | – |
| Arc | 5042 | – | – | – | – | – | – | 11/0/15 |
| Base | 8453 | 15 | – | 2 | 83/4 | 31/5 | – | 101/24/37 |
| Plasma (只读) | 9745 | 19 | – | – | 74/3 | 31/4 | – | – |
| Arbitrum One | 42161 | 21 | – | 3 | 40/1 | 62/7 | – | 51/4/15 |
| Celo (只读) | 42220 | 6 | – | – | – | – | – | – |
| Avalanche (只读) | 43114 | 18 | – | 1 | 38/1 | – | – | – |
| Ink (只读) | 57073 | 14 | – | – | – | – | – | – |
| Linea (只读) | 59144 | 9 | – | – | 23/2 | – | – | – |
| Scroll (只读) | 534352 | 5 | – | – | – | – | – | – |
| Katana | 747474 | – | – | – | – | – | – | 35/5/9 |

\* World Chain 保留详情和持仓发现。2026-12-27（新加坡时间，UTC+8）20:05:28 采集的 [Blue 原始请求](https://api.morpho.org/v0/blue/markets?chain_id=480) 和 20:12:57 采集的 [limit=1000 请求](https://api.morpho.org/v0/blue/markets?chain_id=480&limit=1000) 均返回 34 个不同的 `market_id`，`cursor` 均为 `null`。其中 25 个满足 `collateral_token` 非零地址且 `lltv_wad > 0`。20:05:29 采集的 [listed=true 全局列表](https://api.morpho.org/v0/blue/markets?listed=true&limit=1000) 按 `chain_id === 480` 筛选后为 0 个，故表中已收录市场数为 0。

BNB Smart Chain 的 Morpho 直达入口沿用 `96a5b2f`。目录查询限于 15 条索引链，链上访问另按 16 条原有网络的 SDK 部署判断。2026-12-27 通过 BSC PublicNode 对 SDK 地址执行 `eth_getCode`，Blue、Bundler3、GeneralAdapter1 分别有 15582、1547、13830 字节代码。[基线矩阵](../app/lib/protocols/scope-96a5b2f.json) 来自该提交的协议部署表、Spark 非桥接金库地址、SDK 地址和路由能力。[对比测试](../app/lib/protocols/networks.test.ts) 检查当前目录与操作开关的交集、Blue 和 GA1 地址、杠杆及兑换开关，另查目录外的操作开关。矩阵不覆盖页面、额度和交易编码。

在生产预览打开 [Gauntlet x Lista BNB Vault](https://bscscan.com/address/0x57134a64b7cd9f9eb72f8255a671f5bf2fe3e2d0) 的 `/vaults/56/…` 直达页，可读取 WBNB 及份额价格并打开存取款面板。该地址按自定义 ERC-4626 显示。[直达页测试](../app/routes/vaults/detail.test.tsx) 关闭目录，分别验证 WBNB 和份额的正额度按钮，交易发往对应代币合约，内容均为 `approve(0x87c93660ECe6E68C6492EabBbBdbaafA102ae3a3, 0)`。金库本身未核验，不提供以它为 spender 的撤销。直达页还会批量检查同链 SDK Bundler3 注册表内其他官方适配器的已有额度。仅在正额度时显示撤销，BNB 上只有 GA1。杠杆页有开仓和退出标签。市场详情仅用占位 ID 验证路由，未验证可成交市场。

## 官方数据与合约

- [AaveKit](https://api.v3.aave.com/graphql) 的 `chains` 和 `markets` 返回 21 条有供应储备的主网。排除测试网。Ethereum 包含 Core、EtherFi、Horizon 和 Lido 四个池。
- [Euler V3](https://v3.euler.finance/v3/chains) 按链查询 `evk/vaults` 和 `earn/vaults`。Arc 两项为零。Unichain 保留两类请求，[Earn](https://v3.euler.finance/v3/earn/vaults?chainId=130&limit=100&offset=0) 当日返回 `total=0`，按成功的空列表处理。AccountLens 对照 [Euler 部署文件](https://github.com/euler-xyz/euler-interfaces/tree/master/addresses)。在原六条链之外增加 HyperEVM、Plasma、Avalanche 和 Linea。
- Fluid 逐链核对 [借贷](https://api.fluid.instadapp.io/v2/borrowing/9745/vaults) 和 [存款](https://api.fluid.instadapp.io/v2/lending/9745/tokens)，新增 Plasma。VaultResolver 来自 [Fluid 部署表](https://github.com/Instadapp/fluid-contracts-public/blob/main/deployments/deployments.md)。
- [Lista Moolah](https://api.lista.org/api/moolah/allMarkets) 与 `/api/moolah/borrow/markets`、`/api/moolah/vault/list` 返回的网络仍为 Ethereum、BNB Smart Chain 和 Robinhood Chain。合约见 [Lista 文档](https://docs.bsc.lista.org/for-developer/lista-lending/smart-contract)。
- [Morpho 网络](https://api.morpho.org/v0/chains) 与 [Blue](https://api.morpho.org/v0/blue/markets?listed=true&limit=1000)、[V1](https://api.morpho.org/v0/vaults-v1?listed=true&limit=1000)、[V2](https://api.morpho.org/v0/vaults-v2?listed=true&limit=1000) 交叉核对。单独查询 [World Chain](https://api.morpho.org/v0/blue/markets?chain_id=480)。Alpen 没有可用的索引数据。
- [Gnosis 注册表](https://github.com/sparkdotfi/spark-address-registry/blob/master/src/Gnosis.sol) 给出的 PoolAddressesProvider 为 `0xA98DaCB3fC964A6A0d2ce3B77294241585EAbA6d`。链上调用 `getPool`、`getPriceOracle`、`getPoolDataProvider` 与 [适配器](../app/lib/protocols/spark.ts) 一致。Pool 的 `getReservesList` 返回 9 项。
- 依据 [Spark 各链注册表](https://github.com/sparkdotfi/spark-address-registry/tree/master/src) 加入 10 个 Vault V2。Ethereum 有 4 个，Arbitrum、Avalanche、Robinhood 各 1 个，X Layer 有 3 个。逐项调用 `asset`、`totalAssets` 和 `vsr`。spETH 不按美元面值估算。
- 在 Chromium 中从本地页面对 [publicRpcUrls](../app/lib/wagmi.ts) 发起跨域 JSON-RPC 请求。29 条链的 Multicall3 都通过 `getChainId()` 和 `aggregate3` 内嵌 `getChainId()` 校验。ZKsync Era 使用 viem 的 `0xF9cda624FBC7e059355ce98a31693d299FACd963`，其余使用 `0xcA11bde05977b3631167028862bE2a173976CA11`。公共节点可用性随时变化。
- [Merkl](https://api.merkl.xyz/v4/chains) 的用户奖励接口逐链实测拒绝 Metis 和 ZKsync Era。只在该接口排除这两个 ID，27 链合并请求返回 200。

## World Chain 和 X Layer 模拟节点实测

2026-12-27（新加坡时间，UTC+8）从 [ChainList 的 RPC 清单](https://chainlist.org/rpcs.json) 筛选公开 HTTPS 节点。20:45:17 至 20:45:23 用 curl 从 `http://127.0.0.1:14879` 的 Origin 发起 POST 和 OPTIONS，预检声明 POST 和 `content-type`。20:46:15 至 20:46:17 在 Chrome 中从 `http://127.0.0.1:14878` 用原生 fetch 复测，无密钥、代理转发或跨域豁免。

| 链 | 首选公共 RPC | 浏览器 eth_chainId | OPTIONS | POST | eth_simulateV1 三个调用的 status |
|---|---|---|---|---|---|
| [World Chain](https://chainlist.org/chain/480) | `https://480.rpc.thirdweb.com` | `0x1e0` | 204 | 200 | 0x1 / 0x1 / 0x1 |
| [X Layer](https://chainlist.org/chain/196) | `https://xlayer.drpc.org` | `0xc4` | 204 | 200 | 0x1 / 0x1 / 0x1 |

两者 POST 均返回 `Access-Control-Allow-Origin: *`。请求使用 viem 的 `simulateCalls` 格式，区块为 `latest`，单个 `blockStateCalls` 元素包含从 0x11…11 到 0x22…22、0x33…33 的两个空数据调用及 viem 追加的零地址调用。结果仅验证当时的跨域访问和方法可用性。

### 公共端点的使用条件和降级

- thirdweb 在 [World Chain 网络页](https://thirdweb.com/world-chain) 列出上述公共地址。[项目 API Key 文档](https://portal.thirdweb.com/account/api-keys) 说明专用 RPC Edge 使用项目凭据。未查到裸 URL 的固定匿名 RPS 或 SLA。[服务条款](https://thirdweb.com/terms) 保留停止服务的权利。
- dRPC 在 [X Layer 钱包配置](https://drpc.org/chainlist/xlayer-mainnet-rpc) 列出无密钥地址。[限流说明](https://drpc.org/docs/howitworks/ratelimiting) 给出的免费层通常为 25 RPS，批量最多 3 项，超时上限 2 秒，网络可单独限流。每 30 天 5000 万 CU 从注册日起算，未确认匿名 X Layer 请求享有固定额度。[使用条款第 1.3 条](https://drpc.org/terms-of-use) 要求注册，限定个人使用或代表实体使用。公开配置未明确豁免匿名生产应用。
- 选用依据为服务商公开配置和上述无密钥浏览器实测。需要保证容量或生产使用权限时，应向服务商确认适用条款和配额，配置已获授权的自定义 RPC。
- [读取顺序](../app/lib/wagmi.ts) 为用户自定义 RPC、首选公共 RPC、原链默认 RPC，按 URL 去重。限流或连接失败时可回退读取。原节点也保留为模拟候选，但同轮模拟实测 World Chain 的 `https://worldchain-mainnet.g.alchemy.com/public` 返回 HTTP 401 和 -32600，X Layer 的 `https://rpc.xlayer.tech` 返回 HTTP 403 和 -32601。HTTP 失败均不能证明方法缺失。

### 授权预检时效

[预检](../app/lib/tx/preflight.ts) 按读取顺序逐个尝试，在同一端点并行请求最新区块和组合模拟。即使首选端点不支持模拟，也保留本轮读到的最新有效高度。模拟构造一个子块，用其高度减一核对父块，避免依赖合成时间戳。

- 设出块间隔为 T。候补链头和模拟父块相对已读最高有效区块最多落后 `ceil(2 秒 / T)` 块，父块相对同端点链头最多领先同样的块数。这样允许并行请求跨越出块边界和约两秒的节点传播差异。World Chain、X Layer、BNB 分别容许 1、2、5 块。
- 真实链头时间与本机时间偏差最多为 `max(10 秒, 3 × T)`，防止所有节点同步停滞。快链留出请求耗时和时钟误差，Ethereum 允许三个时隙共 36 秒。T 默认取锁定版本 viem 的 `blockTime`。缺值及 BNB、Tempo 的较快节奏按 2026-12-27 相隔 100 块的时间戳估算，单位毫秒，BNB 450、X Layer 1000、HyperEVM 约 1000、Tempo 540、Robinhood 130、Arc 500、Katana 1000。
- 过期或无法核对时换下一个端点，全部不合格则停止授权。有效模拟中的回滚直接停止。只有所有端点链头有效且模拟均明确返回数值 -32601 时，普通授权才可在授权后单独模拟业务调用。原子 Max 还款始终需要有效的整批模拟。

## 浏览器与首屏

开发服务器和生产预览均使用 Chromium。核对标题、两个网络选择器、All chains、13 条新增链各自的 Markets 和 Vaults（含小额产品）、详情只读提示，以及非 Morpho 网络的市场、金库和杠杆入口。连续切换时 Aave 出现限流，单独重试后 Ink、Linea、Scroll 的金库可读。Gnosis 的 SparkLend 和 Avalanche 的 Spark Vault V2 都能单独打开。

下表为两版生产预览首组完整冷启动对照。每次用新的浏览器上下文，窗口 1440 × 920，未连接钱包，默认排序，每页 25 行。首屏时间从导航开始到表格出现首个美元金额，包含部分协议先到达的情况。数据请求计 fetch 和 XHR，全部请求包括图片、脚本和样式。

| 页面 | 首个金额 | 5 秒数据请求 | 20 秒数据请求 | 20 秒图片请求 | 20 秒全部请求 |
|---|---:|---:|---:|---:|---:|
| Markets 基线 | 1121 ms | 226 | 226 | 83 | 335 |
| Markets 新版 | 1149 ms | 175 | 175 | 109 | 308 |
| Vaults 基线 | 1106 ms | 388 | 432 | 71 | 530 |
| Vaults 新版 | 1191 ms | 190 | 198 | 87 | 310 |

Markets 总行数从 1925 到 2151，Vaults 从 895 到 1081。Morpho 金库 APY 请求从 253 降到 9，按当前页加载，按 APY 排序或设置下限时扩大到符合条件的产品。AaveKit 按最多五条链合并查询，Ethereum 单独读取。RPC 批量读使用 4 KiB 分组。

第二轮 Markets 为 1199 → 1293 ms，20 秒数据请求 226 → 175。第二轮新版 Vaults 有 78 项链上读数或价格不完整，后续重测也遇到公共接口限流，Chromium 记录到 Morpho HTTP 429。未将缺少整个协议的数据算作性能提升。上述数据只适用于本次环境，无法据此认定首屏加速。

另用已保存的 Ethereum 金库列表和模拟价格、APY 响应测试分页。开启小额产品后共 170 行，首屏排序稳定时累计请求 50 项，第二页累计 72 项，点击 APY 全局排序后覆盖全部 170 项。

## 图标抽查

按图标位置统计，字母占位和只有文字均计缺失。检查图片解码后的 naturalWidth 和页面残留的破图。对比相同查询下的实时排序，资产组成有波动。生产列表观察 20 秒，Dashboard 观察约 18 秒。

| 页面 | 基线缺失 | 新版缺失 |
|---|---:|---:|
| Markets 主资产 | 0 / 30 | 0 / 29 |
| Vaults 主资产 | 6 / 50，第二轮 8 / 50 | 0 / 50 |
| Dashboard 持仓及奖励代币 | 7 / 32 | 0 / 32 |
| Aave Ethereum Core USDC 详情代币 | 0 / 1 | 0 / 1 |
| Markets、Vaults 每页的链及协议图标 | 各 50 / 50 | 各 0 / 50 |

基线部分位置已有色点。新版两页另有 3 和 5 个奖励代币图标，均解码成功。网络菜单 29 个链图标和协议筛选器 6 个图标加载成功。Dashboard 基线有 25 个持仓代币图标和 7 条纯文字奖励，新版保留 wrapper 地址并按 Merkl underlyingTokenId 补图。Ink 单链 14 个金库复测无代币缺图。Linea 的 REX33 等长尾资产仍可能显示字母。仓库 Caddy 配置没有设置限制图片的 CSP。

使用留存的 AaveKit 响应，依次阻断 USDC 详情的图片。浏览器按 Aave、Morpho CDN、Trust Wallet 校验和地址、DefiLlama 的顺序请求，全部失败后显示 `US`，没有残留破图。

## 交易和 Dashboard 回归

第二阶段保留基线[协议和网络范围](../app/lib/protocols/verified.ts)。详情页按协议、链和产品标识匹配目录，操作面板继续执行原有链上核验和风险限制。[2A 分叉记录](MULTI_PROTOCOL_2A_FORK.md) 和 [2B 分叉记录](MULTI_PROTOCOL_2B_FORK.md) 记录抽测样本。新增的 Euler HyperEVM、Spark Vault V2 仍只读。第三阶段继续限定已验证的 Ethereum 路径。

撤销已有 ERC-20 授权独立于交易范围。只读网络在执行层只允许单独的 `approve(spender, 0)`。[归属检查](../app/lib/tx/spender.ts) 对照链上的协议工厂、池 Provider、固定部署地址或已解析的协议目录记录。目录故障且没有可信记录时隐藏该 spender 的撤销按钮并说明原因。自定义 ERC-4626 的 `asset()` 和正额度不能证明协议归属。发送前重新核对目录或注册表，复读账户对该 spender 的链上额度，只有正额度才发送独立撤销，确认后再核对归零结果。

第三轮生产构建回放中，Plasma 和 Ethereum 上未收录的 Fluid 金库在空目录和 HTTP 503 下均无撤销按钮。同一地址补入 Plasma 测试目录且资产匹配后可见撤销。Gnosis Aave USDC 在点击时额度已归零的情况下没有发送请求，正额度时仅向测试钱包请求一次对目录 Pool 的零额度授权。13 条新增链逐一验证了只读入口。

本次在 Ethereum 区块 26717329 的本地 Osaka Anvil 分叉上通过 10 项测试。第二阶段覆盖 Aave、Spark、Lista、Euler、Euler 尾差、Fluid、Morpho 的 Max 还款。第三阶段覆盖 Euler、Aave / Spark 和 Fluid。归档节点直连出现 TLS 中断，完整通过的一轮经本地只读转发器重试同一 dRPC 端点。另在区块 26716021 通过 Morpho DAI / sDAI 开仓和完全退出测试。仅向本地分叉发送交易。

固定时间和持仓响应回放 Dashboard 的 26 个用例，对比 Morpho 汇总区、表格行和告警。屏蔽外部图片，Merkl 使用空响应，其他协议的实时发现不在该基线内。以下列出原始文本差异，统一品牌名和空白后，所有用例的金额、健康因子、行顺序和告警均一致。

| 差异 | 用例 |
|---|---|
| 品牌和链图标引入的行内换行 | `supply-ok`, `m-ok`, `mix-ok`, `debt-ok`, `loading`, `debt-oracle`, `debt-noprice`, `two-ok`, `two-oracle`, `two-both-oracles`, `two-missing`, `m-chain`, `v-ok`, `v-v1`, `v-v2`, `v-rpc`, `v-chain` |
| 仅品牌 | `debt-read503`, `m-users`, `v-both`, `v-batch` |
| 仅行内换行，截取范围不含品牌 | `isolate-ok`, `isolate-oracle`, `isolate-usdc` |
| 原文一致 | `isolate-rest`, `isolate-market` |
