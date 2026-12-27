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
- 在 Chromium 中从本地页面对 [publicRpcUrls](../app/lib/rpcTransport.ts) 发起跨域 JSON-RPC 请求。29 条链的 Multicall3 都通过 `getChainId()` 和 `aggregate3` 内嵌 `getChainId()` 校验。ZKsync Era 使用 viem 的 `0xF9cda624FBC7e059355ce98a31693d299FACd963`，其余使用 `0xcA11bde05977b3631167028862bE2a173976CA11`。公共节点可用性随时变化。
- [Merkl](https://api.merkl.xyz/v4/chains) 的用户奖励接口逐链实测拒绝 Metis 和 ZKsync Era。只在该接口排除这两个 ID，27 链合并请求返回 200。

## 29 链公共 RPC 与回退顺序

2026-12-27（新加坡时间）对照 `c3e45ab`。[公共表及传输参数](../app/lib/rpcTransport.ts) 包含 29 × 3 个免密钥 HTTPS 地址。同一链上选择三个不同的公开服务方。无法从外部确认聚合网关是否共享上游节点或机房。候选来自 [ChainList](https://chainlist.org/rpcs.json)、官方网络资料及服务商的公开入口。表中每链从上到下为读取及预检顺序。

- [wagmi](../app/lib/wagmi.ts) 先试用户配置，再试公共表。按解析后的 URL 去重，不再追加未经筛选的 viem 默认 URL。[Settings](../app/routes/settings.tsx) 显示公共顺序。自定义 URL 仅存本机，故障时查询会到达后备服务商，可能包含查询的账户地址和调用数据。
- 两层 `retryCount: 0`，不做后台探活或动态排名。HTTP 超时 4 秒。单端点错误可立即切换，保留 viem 对执行回滚等错误的终止规则。现有页面查询层的重试、缓存与刷新策略不变。
- 按组合模拟可用性、重复读取成功次数、读取延迟和限流情况排固定顺序。HyperEVM 的官方节点虽读得快，但此前四轮中三轮失败，本次也缺少模拟，故安排在两家支持模拟的网关之后。World Chain 的 dRPC 重复读出现错误 19，Stable 的 dRPC 也有相同问题，均未选用。Metis 的 OnFinality 一轮落后 139709 块，已排除。
- `http.batch` 的单位是 JSON-RPC 方法数，等待 0 ms。dRPC、Sentio、thirdweb 最多 3 项，其他通过 10 项的节点最多 5 项。SwiftNodes 拒绝两项批量，用户 RPC 能力未知，两者均单发。合约层 Multicall3 的 4096 字节分组和 Spark 的原子读取不变。
- 预检在当前端点并发发出链头与模拟，成功即停。每个端点另设 4 秒计时，包括响应头到达后正文停滞的情况。三个公共节点的合计等待预算为 12 秒，含独立自定义节点最多 16 秒，另有事件循环调度开销。超时、HTTP 错误、缺失链头与落后结果均不能当作方法缺失。只有全部端点的链头都有效且模拟都明确给出数值 `-32601` 才能按下文规则跳过。详见[配置与预检测试](../app/lib/rpc.test.ts)及[交易流程测试](../app/lib/tx/useTxFlow.test.ts)。

在 375 × 800 的生产预览中核对 Settings 的 29 组有序列表及 87 个 URL，保存 Ethereum 自定义值、重载、重置并再重载均通过。页面无横向溢出。

### 读取路径核对

| 入口 | 实际链上读取 |
|---|---|
| [useChainReads](../app/lib/morpho-api/onchain.ts)、市场及金库、Lista、Spark | `useConfig` 取得同一配置，`readContracts` 或 `multicall` 按链执行 |
| [各协议持仓](../app/lib/protocols/positions/shared.ts)、[Dashboard](../app/lib/dashboard/useDashboard.ts)、[Merkl](../app/components/rewards/MerklRewards.tsx) | wagmi 的合约读取和字节码检查，目录、价格、奖励等 HTTP API 保持原入口 |
| 借贷、兑换、杠杆、[Euler 日志](../app/lib/leverage/euler/operators.ts)、Morpho SDK | wagmi hooks、actions 或调用方传入的公共客户端，SDK 不自建远程 HTTP 客户端 |
| [交易流程](../app/lib/tx/useTxFlow.ts)、[原子还款](../app/lib/tx/atomic.ts) | 公共读取和回执来自同一配置，签名与钱包能力查询继续使用钱包。预检是应用中唯一直接创建公共客户端的地方，按需复用同一 fallback 内的子 transport，保留每一项错误 |
| 本地测试 | 分叉脚本只连回环 Anvil，测试替身不走生产 RPC |

### 浏览器端点实测

2026-12-27 22:20–22:31，Chromium 从 `http://localhost:14878` 直接跨域请求，未关闭跨域检查。CDP 记录预检，POST 为 `application/json`。每行取一次可复核的完整探测样本，优先保留方法成功、批量覆盖较大的样本。另做四次限时读取来显示波动，不能据此推算长期 SLA。

- **链 ID** 为实际 `eth_chainId` 的十进制值，87 项均与配置相符。OPTIONS / POST 是预检和链 ID 请求的 HTTP 状态。**高差 / 秒龄** 为同轮并发 `eth_blockNumber` 与最高值相差的块数、随后 `eth_getBlockByNumber(latest,false)` 时间戳距本机的秒数（四舍五入）。高差按各自轮次计算。Robinhood 的 16 块约 2 秒。ZKsync Era、Metis 偶有多个节点一起停在同一高度超过 10 秒，未放宽预检时效。
- **冷 / 读** 为该轮首次 `eth_chainId`（含跨域预检）和后续 `eth_call` 的毫秒数。筛选阶段允许 4.5–9.5 秒以区分慢响应和不支持。**四次成功 / 中位** 为另一次连续四次 `aggregate3` 读取中 4 秒内成功次数及成功样本中位耗时。首个请求也包含建连。
- **MC / Logs** 分别是 Multicall3 `aggregate3` 内嵌 `getChainId()` 并核对返回的链 ID，以及对同一合约查 `eth_getLogs`（起止均为链头减 2，空数组也算成功）。87 个节点均通过 MC，84 个通过 Logs。SwiftNodes 三个入口有日志权限或配额限制。当前 [Euler 日志查询](../app/lib/leverage/euler/operators.ts) 在 Ethereum，三个候选均通过小范围测试，大范围查询仍可能限流。
- **模拟单发 / 合批** 为 `eth_simulateV1` 在 latest 上的两次 `getChainId()` 加零地址调用，以及与最新区块读取同批时的结果。✓ 表示单发三次调用均成功，合批列表示返回三项模拟及区块高度。× 表示未得到完整批响应。HTTP 状态与 RPC 错误码用 · 分隔。World Chain 的 Alchemy 单发被浏览器跨域拦截，同一 Origin 和参数用 curl 复查为 401·-32600，合批实测通过。**26 条链的首选支持模拟**，ZKsync Era、Metis 和 Avalanche 在本轮都未找到支持该方法的可用节点，三链均为只读。
- **批量实测 → 配置** 从 2、3、5、10 逐级测试（一次 MC 加若干次 `eth_chainId`），按 ID 核对全部返回。达到已知配额、足够覆盖配置或首个失败即停止。≥ 为实测下界，10→429 表示到 10 项碰到限流，不能断定硬上限是 5。未公布上限的服务商没有做压力测试。

| 链 ID | 顺序 | 提供方 | HTTPS 端点 | OPTIONS / POST | 高差 / 秒龄 | 冷 / 读 ms | 四次成功 / 中位 ms | MC / Logs | 模拟单发 / 合批 | 批量实测 → 配置 |
|---|---:|---|---|---|---|---|---|---|---|---|
| Ethereum 1 | 1 | PublicNode | `https://ethereum-rpc.publicnode.com` | 204/200 | 0/9 | 822/194 | 3/4 · 196 | ✓ / ✓ | ✓ / ✓ | ≥10 → 5 |
| Ethereum 1 | 2 | Sentio | `https://mainnet.rpc.sentio.xyz` | 200/200 | 0/9 | 1271/276 | 4/4 · 412 | ✓ / ✓ | ✓ / ✓ | ≥5 (10→429) → 3 |
| Ethereum 1 | 3 | dRPC | `https://eth.drpc.org` | 204/200 | 0/9 | 1035/394 | 4/4 · 390 | ✓ / ✓ | ✓ / ✓ | ≥3 → 3 |
| OP Mainnet 10 | 1 | PublicNode | `https://optimism-rpc.publicnode.com` | 204/200 | 0/0 | 984/178 | 4/4 · 390 | ✓ / ✓ | ✓ / ✓ | ≥10 → 5 |
| OP Mainnet 10 | 2 | dRPC | `https://optimism.drpc.org` | 204/200 | 0/0 | 943/319 | 3/4 · 700 | ✓ / ✓ | ✓ / ✓ | ≥3 → 3 |
| OP Mainnet 10 | 3 | Sentio | `https://optimism.rpc.sentio.xyz` | 200/200 | 0/0 | 981/287 | 2/4 · 1636 | ✓ / ✓ | ✓ / ✓ | ≥5 (10→429) → 3 |
| BNB 56 | 1 | Sentio | `https://bsc.rpc.sentio.xyz` | 200/200 | 3/2 | 1012/518 | 4/4 · 424 | ✓ / ✓ | ✓ / ✓ | ≥5 (10→429) → 3 |
| BNB 56 | 2 | thirdweb | `https://56.rpc.thirdweb.com` | 204/200 | 0/1 | 2440/951 | 4/4 · 417 | ✓ / ✓ | ✓ / ✓ | ≥3 → 3 |
| BNB 56 | 3 | PublicNode | `https://bsc-rpc.publicnode.com` | 204/200 | 1/1 | 782/654 | 4/4 · 1134 | ✓ / ✓ | ✓ / ✓ | ≥10 → 5 |
| Gnosis 100 | 1 | PublicNode | `https://gnosis-rpc.publicnode.com` | 204/200 | 0/3 | 1002/204 | 4/4 · 361 | ✓ / ✓ | ✓ / ✓ | ≥10 → 5 |
| Gnosis 100 | 2 | dRPC | `https://gnosis.drpc.org` | 204/200 | 0/3 | 2574/468 | 4/4 · 492 | ✓ / ✓ | ✓ / ✓ | ≥3 → 3 |
| Gnosis 100 | 3 | 官方 | `https://rpc.gnosischain.com` | 204/200 | 0/3 | 2387/494 | 4/4 · 1492 | ✓ / ✓ | ✓ / ✓ | ≥10 → 5 |
| Unichain 130 | 1 | PublicNode | `https://unichain-rpc.publicnode.com` | 204/200 | 0/0 | 750/188 | 4/4 · 326 | ✓ / ✓ | ✓ / ✓ | ≥10 → 5 |
| Unichain 130 | 2 | Sentio | `https://unichain-mainnet.rpc.sentio.xyz` | 200/200 | 0/0 | 1346/521 | 4/4 · 294 | ✓ / ✓ | ✓ / ✓ | ≥5 (10→429) → 3 |
| Unichain 130 | 3 | dRPC | `https://unichain.drpc.org` | 204/200 | 0/1 | 1498/504 | 4/4 · 442 | ✓ / ✓ | ✓ / ✓ | ≥3 → 3 |
| Polygon 137 | 1 | dRPC | `https://polygon.drpc.org` | 204/200 | 0/1 | 3537/246 | 4/4 · 252 | ✓ / ✓ | ✓ / ✓ | ≥3 → 3 |
| Polygon 137 | 2 | PublicNode | `https://polygon-bor-rpc.publicnode.com` | 204/200 | 0/2 | 1630/242 | 3/4 · 250 | ✓ / ✓ | ✓ / ✓ | ≥10 → 5 |
| Polygon 137 | 3 | Sentio | `https://matic.rpc.sentio.xyz` | 200/200 | 1/1 | 2560/282 | 4/4 · 545 | ✓ / ✓ | ✓ / ✓ | ≥5 (10→429) → 3 |
| Monad 143 | 1 | thirdweb | `https://143.rpc.thirdweb.com` | 204/200 | 0/1 | 1478/336 | 4/4 · 654 | ✓ / ✓ | ✓ / ✓ | ≥10 → 3 |
| Monad 143 | 2 | Sentio | `https://monad-mainnet.rpc.sentio.xyz` | 200/200 | 1/1 | 1005/1305 | 4/4 · 654 | ✓ / ✓ | -32601 / -32601 | ≥5 (10→429) → 3 |
| Monad 143 | 3 | SwiftNodes | `https://rpc.swiftnodes.io/rpc/monad` | 204/200 | 0/1 | 1926/476 | 2/4 · 742 | ✓ / 429 | ✓ / × | 2→400 → 关 |
| Sonic 146 | 1 | PublicNode | `https://sonic-rpc.publicnode.com` | 204/200 | 0/1 | 1590/221 | 3/4 · 244 | ✓ / ✓ | ✓ / ✓ | ≥10 → 5 |
| Sonic 146 | 2 | Sentio | `https://sonic-mainnet.rpc.sentio.xyz` | 200/200 | 0/1 | 2512/286 | 4/4 · 404 | ✓ / ✓ | ✓ / ✓ | ≥5 (10→429) → 3 |
| Sonic 146 | 3 | 官方 | `https://rpc.soniclabs.com` | 204/200 | 0/2 | 3647/366 | 4/4 · 775 | ✓ / ✓ | ✓ / ✓ | ≥10 → 5 |
| X Layer 196 | 1 | dRPC | `https://xlayer.drpc.org` | 204/200 | 1/2 | 2610/406 | 4/4 · 720 | ✓ / ✓ | ✓ / ✓ | ≥3 → 3 |
| X Layer 196 | 2 | Sentio | `https://xlayer-mainnet.rpc.sentio.xyz` | 200/200 | 3/5 | 1066/305 | 3/4 · 554 | ✓ / ✓ | ✓ / ✓ | ≥5 (10→429) → 3 |
| X Layer 196 | 3 | 官方 | `https://rpc.xlayer.tech` | 204/200 | 0/1 | 841/172 | 4/4 · 414 | ✓ / ✓ | 403·-32601 / -32601 | ≥10 → 5 |
| ZKsync Era 324 | 1 | Sentio | `https://zksync-era.rpc.sentio.xyz` | 200/200 | 0/7 | 6235/293 | 4/4 · 362 | ✓ / ✓ | -32601 / -32601 | ≥3 → 3 |
| ZKsync Era 324 | 2 | thirdweb | `https://324.rpc.thirdweb.com` | 204/200 | 0/2 | 1454/556 | 4/4 · 550 | ✓ / ✓ | -32601 / -32601 | ≥3 → 3 |
| ZKsync Era 324 | 3 | 官方 | `https://mainnet.era.zksync.io` | 204/200 | 0/2 | 1615/324 | 4/4 · 608 | ✓ / ✓ | 403·-32601 / -32601 | ≥10 → 5 |
| World Chain 480 | 1 | thirdweb | `https://480.rpc.thirdweb.com` | 204/200 | 0/1 | 2952/349 | 3/4 · 320 | ✓ / ✓ | ✓ / ✓ | ≥10 → 3 |
| World Chain 480 | 2 | Alchemy | `https://worldchain-mainnet.g.alchemy.com/public` | 200/200 | 0/1 | 971/269 | 4/4 · 334 | ✓ / ✓ | 跨域失败 / ✓ | ≥10 → 5 |
| World Chain 480 | 3 | SwiftNodes | `https://rpc.swiftnodes.io/rpc/worldchain` | 204/200 | 0/1 | 3645/681 | 2/4 · 756 | ✓ / 403·-32001 | ✓ / × | 2→400 → 关 |
| Stable 988 | 1 | Sentio | `https://stable-mainnet.rpc.sentio.xyz` | 200/200 | 1/2 | 1030/285 | 4/4 · 305 | ✓ / ✓ | ✓ / ✓ | ≥5 (10→429) → 3 |
| Stable 988 | 2 | 官方 | `https://rpc.stable.xyz` | 204/200 | 0/2 | 3927/708 | 4/4 · 414 | ✓ / ✓ | ✓ / ✓ | ≥10 → 5 |
| Stable 988 | 3 | thirdweb | `https://988.rpc.thirdweb.com` | 204/200 | 1/2 | 7323/502 | 3/4 · 922 | ✓ / ✓ | ✓ / ✓ | ≥3 → 3 |
| HyperEVM 999 | 1 | dRPC | `https://hyperliquid.drpc.org` | 204/200 | 0/1 | 2607/531 | 4/4 · 513 | ✓ / ✓ | ✓ / ✓ | ≥3 → 3 |
| HyperEVM 999 | 2 | Sentio | `https://hyperevm.rpc.sentio.xyz` | 200/200 | 0/2 | 2781/270 | 4/4 · 290 | ✓ / ✓ | ✓ / ✓ | ≥5 (10→429) → 3 |
| HyperEVM 999 | 3 | 官方 | `https://rpc.hyperliquid.xyz/evm` | 200/200 | 0/0 | 847/178 | 4/4 · 174 | ✓ / ✓ | -32601 / -32601 | ≥10 → 5 |
| Metis 1088 | 1 | PublicNode | `https://metis-rpc.publicnode.com` | 204/200 | 0/7 | 1187/190 | 4/4 · 190 | ✓ / ✓ | -32601 / -32601 | ≥10 → 5 |
| Metis 1088 | 2 | thirdweb | `https://1088.rpc.thirdweb.com` | 204/200 | 0/7 | 2015/354 | 3/4 · 309 | ✓ / ✓ | -32601 / -32601 | ≥3 → 3 |
| Metis 1088 | 3 | 官方 | `https://andromeda.metis.io/?owner=1088` | 204/200 | 0/7 | 3221/578 | 3/4 · 322 | ✓ / ✓ | -32601 / -32601 | ≥10 → 5 |
| Soneium 1868 | 1 | Sentio | `https://soneium-mainnet.rpc.sentio.xyz` | 200/200 | 0/2 | 1388/291 | 3/4 · 284 | ✓ / ✓ | ✓ / ✓ | ≥5 (10→429) → 3 |
| Soneium 1868 | 2 | dRPC | `https://soneium.drpc.org` | 204/200 | 1/4 | 1977/389 | 3/4 · 415 | ✓ / ✓ | ✓ / ✓ | ≥3 → 3 |
| Soneium 1868 | 3 | 官方 | `https://rpc.soneium.org` | 204/200 | 1/4 | 2629/317 | 3/4 · 607 | ✓ / ✓ | ✓ / ✓ | ≥10 → 5 |
| Tempo 4217 | 1 | PublicNode | `https://tempo-rpc.publicnode.com` | 204/200 | 1/2 | 6200/180 | 4/4 · 298 | ✓ / ✓ | ✓ / ✓ | ≥10 → 5 |
| Tempo 4217 | 2 | 官方 | `https://rpc.tempo.xyz` | 200/200 | 0/1 | 1099/340 | 4/4 · 404 | ✓ / ✓ | ✓ / ✓ | ≥10 → 5 |
| Tempo 4217 | 3 | dRPC | `https://tempo-mainnet.drpc.org` | 204/200 | 1/2 | 1100/339 | 3/4 · 483 | ✓ / ✓ | ✓ / ✓ | ≥3 → 3 |
| MegaETH 4326 | 1 | dRPC | `https://megaeth.drpc.org` | 204/200 | 0/1 | 2259/368 | 4/4 · 531 | ✓ / ✓ | ✓ / ✓ | ≥3 → 3 |
| MegaETH 4326 | 2 | thirdweb | `https://4326.rpc.thirdweb.com` | 204/200 | 0/1 | 1508/370 | 4/4 · 630 | ✓ / ✓ | -32601 / -32601 | ≥10 → 3 |
| MegaETH 4326 | 3 | 官方 | `https://mainnet.megaeth.com/rpc` | 204/200 | 1/1 | 1095/346 | 4/4 · 580 | ✓ / ✓ | -32601 / -32601 | ≥10 → 5 |
| Robinhood 4663 | 1 | PublicNode | `https://robinhood-rpc.publicnode.com` | 204/200 | 0/1 | 950/171 | 4/4 · 332 | ✓ / ✓ | ✓ / ✓ | ≥10 → 5 |
| Robinhood 4663 | 2 | thirdweb | `https://4663.rpc.thirdweb.com` | 204/200 | 16/1 | 3646/384 | 4/4 · 389 | ✓ / ✓ | ✓ / ✓ | ≥10 → 3 |
| Robinhood 4663 | 3 | Blockmachine | `https://rpc-robinhood.blockmachine.io` | 200/200 | 7/1 | 3016/830 | 4/4 · 888 | ✓ / ✓ | ✓ / ✓ | ≥10 → 5 |
| Mantle 5000 | 1 | 官方 | `https://rpc.mantle.xyz` | 200/200 | 1/2 | 668/532 | 4/4 · 278 | ✓ / ✓ | ✓ / ✓ | ≥10 → 5 |
| Mantle 5000 | 2 | PublicNode | `https://mantle-rpc.publicnode.com` | 204/200 | 0/2 | 1194/161 | 4/4 · 394 | ✓ / ✓ | ✓ / ✓ | ≥10 → 5 |
| Mantle 5000 | 3 | thirdweb | `https://5000.rpc.thirdweb.com` | 204/200 | 1/4 | 1549/449 | 4/4 · 476 | ✓ / ✓ | ✓ / ✓ | ≥10 → 3 |
| Arc 5042 | 1 | dRPC | `https://arc.drpc.org` | 204/200 | 2/1 | 899/350 | 4/4 · 394 | ✓ / ✓ | ✓ / ✓ | ≥3 → 3 |
| Arc 5042 | 2 | PublicNode | `https://arc-rpc.publicnode.com` | 204/200 | 0/1 | 5891/194 | 3/4 · 849 | ✓ / ✓ | ✓ / ✓ | ≥10 → 5 |
| Arc 5042 | 3 | 官方 | `https://rpc.mainnet.arc.io` | 204/200 | 2/0 | 899/301 | 4/4 · 425 | ✓ / ✓ | -32601 / -32601 | ≥10 → 5 |
| Base 8453 | 1 | PublicNode | `https://base-rpc.publicnode.com` | 204/200 | 0/1 | 1128/427 | 4/4 · 294 | ✓ / ✓ | ✓ / ✓ | ≥10 → 5 |
| Base 8453 | 2 | Sentio | `https://base.rpc.sentio.xyz` | 200/200 | 3/1 | 971/278 | 4/4 · 619 | ✓ / ✓ | ✓ / ✓ | ≥5 (10→429) → 3 |
| Base 8453 | 3 | dRPC | `https://base.drpc.org` | 204/200 | 0/1 | 1375/884 | 4/4 · 584 | ✓ / ✓ | ✓ / ✓ | ≥3 → 3 |
| Plasma 9745 | 1 | thirdweb | `https://9745.rpc.thirdweb.com` | 204/200 | 0/1 | 1282/435 | 4/4 · 514 | ✓ / ✓ | ✓ / ✓ | ≥10 → 3 |
| Plasma 9745 | 2 | SwiftNodes | `https://rpc.swiftnodes.io/rpc/plasma` | 204/200 | 0/1 | 2146/689 | 4/4 · 1150 | ✓ / 403·-32001 | ✓ / × | 2→400 → 关 |
| Plasma 9745 | 3 | 官方 | `https://rpc.plasma.to` | 200/200 | 0/1 | 1963/332 | 2/4 · 1370 | ✓ / ✓ | ✓ / ✓ | ≥10 → 5 |
| Arbitrum One 42161 | 1 | PublicNode | `https://arbitrum-one-rpc.publicnode.com` | 204/200 | 0/1 | 2980/252 | 4/4 · 208 | ✓ / ✓ | ✓ / ✓ | ≥10 → 5 |
| Arbitrum One 42161 | 2 | Sentio | `https://arbitrum-one.rpc.sentio.xyz` | 200/200 | 0/1 | 1642/666 | 3/4 · 328 | ✓ / ✓ | ✓ / ✓ | ≥5 (10→429) → 3 |
| Arbitrum One 42161 | 3 | dRPC | `https://arbitrum.drpc.org` | 204/200 | 3/2 | 1080/396 | 3/4 · 533 | ✓ / ✓ | ✓ / ✓ | ≥3 → 3 |
| Celo 42220 | 1 | PublicNode | `https://celo-rpc.publicnode.com` | 204/200 | 1/1 | 6161/192 | 4/4 · 481 | ✓ / ✓ | ✓ / ✓ | ≥10 → 5 |
| Celo 42220 | 2 | thirdweb | `https://42220.rpc.thirdweb.com` | 204/200 | 0/1 | 1527/417 | 4/4 · 458 | ✓ / ✓ | ✓ / ✓ | ≥3 → 3 |
| Celo 42220 | 3 | Stakely | `https://celo-json-rpc.stakely.io` | 200/200 | 0/1 | 2057/480 | 4/4 · 630 | ✓ / ✓ | ✓ / ✓ | ≥10 → 5 |
| Avalanche 43114 | 1 | PublicNode | `https://avalanche-c-chain-rpc.publicnode.com` | 204/200 | 1/4 | 3317/250 | 3/4 · 464 | ✓ / ✓ | -32601 / -32601 | ≥10 → 5 |
| Avalanche 43114 | 2 | 官方 | `https://api.avax.network/ext/bc/C/rpc` | 204/200 | 1/2 | 1039/368 | 4/4 · 528 | ✓ / ✓ | -32601 / -32601 | ≥10 → 5 |
| Avalanche 43114 | 3 | Sentio | `https://avalanche.rpc.sentio.xyz` | 200/200 | 0/2 | 1678/262 | 2/4 · 898 | ✓ / ✓ | -32601 / -32601 | ≥5 (10→429) → 3 |
| Ink 57073 | 1 | PublicNode | `https://ink-rpc.publicnode.com` | 204/200 | 0/0 | 914/183 | 4/4 · 324 | ✓ / ✓ | ✓ / ✓ | ≥10 → 5 |
| Ink 57073 | 2 | 官方 | `https://rpc-gel.inkonchain.com` | 204/200 | 1/1 | 1927/332 | 4/4 · 1080 | ✓ / ✓ | ✓ / ✓ | ≥10 → 5 |
| Ink 57073 | 3 | dRPC | `https://ink.drpc.org` | 204/200 | 1/2 | 1058/429 | 3/4 · 868 | ✓ / ✓ | ✓ / ✓ | ≥3 → 3 |
| Linea 59144 | 1 | PublicNode | `https://linea-rpc.publicnode.com` | 204/200 | 0/5 | 716/443 | 4/4 · 262 | ✓ / ✓ | ✓ / ✓ | ≥10 → 5 |
| Linea 59144 | 2 | Sentio | `https://linea.rpc.sentio.xyz` | 200/200 | 0/5 | 1734/278 | 3/4 · 547 | ✓ / ✓ | ✓ / ✓ | ≥3 → 3 |
| Linea 59144 | 3 | thirdweb | `https://59144.rpc.thirdweb.com` | 204/200 | 0/5 | 1212/369 | 3/4 · 384 | ✓ / ✓ | ✓ / ✓ | ≥3 → 3 |
| Scroll 534352 | 1 | Sentio | `https://scroll.rpc.sentio.xyz` | 200/200 | 0/2 | 1120/261 | 3/4 · 317 | ✓ / ✓ | ✓ / ✓ | ≥5 (10→429) → 3 |
| Scroll 534352 | 2 | PublicNode | `https://scroll-rpc.publicnode.com` | 204/200 | 0/1 | 1296/172 | 4/4 · 423 | ✓ / ✓ | -32601 / -32601 | ≥10 → 5 |
| Scroll 534352 | 3 | 官方 | `https://rpc.scroll.io` | 204/200 | 0/2 | 1275/375 | 4/4 · 505 | ✓ / ✓ | -32601 / -32601 | ≥10 → 5 |
| Katana 747474 | 1 | Sentio | `https://katana.rpc.sentio.xyz` | 200/200 | 0/1 | 1267/518 | 3/4 · 281 | ✓ / ✓ | ✓ / ✓ | ≥5 (10→429) → 3 |
| Katana 747474 | 2 | 官方 | `https://rpc.katana.network` | 204/200 | 0/1 | 3813/532 | 3/4 · 251 | ✓ / ✓ | ✓ / ✓ | ≥10 → 5 |
| Katana 747474 | 3 | dRPC | `https://katana.drpc.org` | 204/200 | 1/1 | 1432/425 | 4/4 · 659 | ✓ / ✓ | ✓ / ✓ | ≥3 → 3 |

### 服务条款与匿名额度出处

按表中提供方查阅。免密钥可访问只表示本次测试无需凭据，无法据此确认持续的生产授权、配额或可用性。需保障容量时请在 Settings 配置已获授权的服务。

| 提供方 | 依据与限制 |
|---|---|
| PublicNode | [FAQ](https://publicnode.com/) 说明匿名免费且共享限流，[条款](https://www.publicnode.com/terms)未给各链固定匿名额度。 |
| dRPC | [限流说明](https://drpc.org/docs/howitworks/ratelimiting) 给出免费层通常 25 RPS、批量最多 3 项。[使用条款](https://drpc.org/terms-of-use)有注册要求，未确认裸 URL 享有注册用户的额度或生产权限。 |
| Sentio | [服务商网站条款页](https://www.sentio.xyz/terms/)及 [ChainList](https://chainlist.org/rpcs.json) 未能确认独立的匿名 RPC 配额，多个入口在 10 项时返回 429。 |
| thirdweb | [条款](https://thirdweb.com/terms)及[项目凭据说明](https://portal.thirdweb.com/account/api-keys)未承诺裸 URL 的固定 RPS，实测有 429。 |
| SwiftNodes | [定价及公共限制](https://swiftnodes.io/pricing)列出的共享演示额度为 2 请求/秒，禁用批量。不能套用注册免费账户配额。 |
| Alchemy、Blockmachine、Stakely | [Alchemy 法律中心](https://legal.alchemy.com/)及[World Chain](https://www.alchemy.com/rpc/worldchain)、[Blockmachine Robinhood](https://blockmachine.io/docs/robinhood-rpc)、[Stakely 公共节点](https://docs.stakely.io/public-nodes/introduction)和[条款](https://stakely.io/policies/terms-of-use)。未确认这些 URL 的固定匿名 RPS。 |
| 官方，有量化说明 | [X Layer](https://web3.okx.com/fr/onchainos/dev-docs/xlayer/developer/rpc-endpoints/rpc-endpoints) 每 IP 100 请求/秒，[ZKsync](https://docs.zksync.io/zksync-network/zksync-era/network-details) 通常为每客户端 10–100 RPS，[Katana](https://docs.katana.network/katana/technical-reference/network-information/) 100 请求/秒。 |
| 官方，受限公共服务 | [Metis](https://docs.metis.io/andromeda/dapp/infra/rpcs)、[Soneium](https://docs.soneium.org/docs/tos)、[MegaETH](https://docs.megaeth.com/developer-docs/overview-2)、[Mantle](https://www.mantle.xyz/terms)。[Plasma 网络说明](https://www.plasma.org/docs/plasma-chain/network-information/connect-to-plasma)及[条款](https://www.plasma.org/terms-of-service)需特别注意，官方公共入口限流，不适合生产负载，仅作末位候补。Tatum 重测返回 -16401，dRPC 返回 HTTP 400，均未添加。 |
| 官方，未查到可确认的匿名 RPC 专项额度 | [Gnosis](https://www.gnosischain.com/legal/terms-conditions)、[Sonic](https://soniclabs.notion.site/Sonic-Website-Terms-and-Conditions-87e482091a6443d3ab7476cfa751b977)、[Stable](https://www.stable.xyz/tos)、[HyperEVM](https://hyperliquid.gitbook.io/hyperliquid-docs/for-developers/hyperevm)、[Tempo](https://docs.tempo.xyz/)、[Arc](https://docs.arc.io/terms)、[Avalanche](https://www.avax.network/legal/terms-of-use)、[Ink](https://inkonchain.com/terms)、[Scroll](https://scroll.io/terms-of-service)。这些链接提供网络或使用说明，未核实的条款和额度保留为未知。 |

### 生产构建验证与 c3e45ab 对照

两版均用本地 Vite 生产预览和 Chromium，1440 × 920，每次导航用新上下文，不连接钱包。Markets、Vaults 设 `?network=all`，Dashboard 默认跨链，观察 `?address=0xd8da6bf26964af9d7eed9e03e53415d37aa96045`。从导航起每 25 ms 检查表格正文首个带美元符号的数值。请求按浏览器发起计数，包括失败和回退。数据为 fetch/XHR，RPC 为其中携带 JSON-RPC 的 HTTP 请求，一次批量记一次。全部包含图片、样式等资源。

| 页面 | 首个金额 ms | 5 秒数据 | 20 秒数据 | 20 秒 RPC | 20 秒全部 | 20 秒目录行数或 Dashboard 表格行数 |
|---|---:|---:|---:|---:|---:|---:|
| Markets | 1759 → 1525 | 163 → 47 | 178 → 153 | 63 → 38 | 275 → 263 | 839 → 838 |
| Vaults | 1365 → 1560 | 195 → 60 | 201 → 181 | 67 → 47 | 320 → 298 | 567 → 568 |
| Dashboard | 1135 → 1232 | 118 → 131 | 148 → 139 | 42 → 33 | 183 → 174 | 5 → 5 |

每版取相邻的一次完整三页采样。实时 API、限流和到达顺序会影响首个金额及 5 秒计数。20 秒三页合计 RPC 请求 172 → 118，Vaults 和 Dashboard 首个金额分别晚 195 和 97 ms。目录均差一行，不据此判断数据完全一致或性能稳定提升。

**阻断首端点时**，Playwright 只对每链首个公共 URL 执行网络中止，不伪造后备响应。浏览器从生产模块取得实际 wagmi 配置及 `simulateFresh`（仅在本地为压缩模块增加测试引用）。对 29 条链分别用 `config.getClient({ chainId }).request` 发出 Multicall3 `aggregate3`，核对返回的链 ID 和实际访问的 URL 顺序。两链并发时 26/29 通过，Polygon、Monad、Metis 的两个备选均超时。再逐链串行测得 29/29，其中 26 条走第二个，Ethereum、BNB 和 X Layer 走第三个。页面并不一定会用到每条链的 RPC，因此另测未插桩的三个页面。

同时阻断全部首选 URL，20 秒内 Markets、Vaults、Dashboard 分别出现 838、567、5 行，首个金额分别为 1533、1184、1189 ms。三页合计触发了 18 条链的首选 RPC，18 条均观察到后备节点返回合约数据。Dashboard 仍提示 Avalanche 的 Spark 存款读取不完整。在相同阻断条件下单独重跑 Dashboard，20 秒时未再出现该告警。RPC 能回退不代表每项协议查询都会成功。

**组合预检**使用真实公共节点，全程不阻断、不签名、不广播。从 `0x1111111111111111111111111111111111111111` 发起，对下表代币模拟 `approve(本链 Morpho, 12345)` 和 `allowance(该账户, 本链 Morpho)`。检查链头和模拟父块、两项均成功、第二项恰好读到 12345。16/16 通过，无跳过，12 条只访问首个端点，HyperEVM、Tempo、Katana 访问两个，OP Mainnet 访问三个。前期筛选时 Robinhood 曾遇到三个节点均超时，单独复测及最终轮均通过。该样本检验临时状态传递，不代表所有业务调用均可执行。

表中为**成功端点序号 / 总耗时 ms**，含之前失败节点的等待。– 为只读链，未做授权组合测试。

| 链 ID | 阻断首端点，两链并发 | 阻断首端点，串行 | 组合预检 | 测试代币 |
|---|---|---|---|---|
| Ethereum 1 | 2 / 1172 | 3 / 4840 | 1 / 3568 | `0xC02aaA39b223FE8D0A0e5C4F27eAD9083C756Cc2` |
| OP Mainnet 10 | 2 / 2076 | 2 / 1037 | 3 / 10040 | `0x4200000000000000000000000000000000000006` |
| BNB 56 | 2 / 1744 | 3 / 5255 | 1 / 2097 | `0xbb4CdB9CBd36B01bD1cBaEBF2De08d9173bc095c` |
| Gnosis 100 | 2 / 845 | 2 / 858 | – | – |
| Unichain 130 | 2 / 704 | 2 / 737 | 1 / 753 | `0x4200000000000000000000000000000000000006` |
| Polygon 137 | 超时 | 2 / 780 | 1 / 999 | `0x0d500B1d8E8eF31E21C99d1Db9A6444d3ADf1270` |
| Monad 143 | 超时 | 2 / 1148 | 1 / 812 | `0x3bd359C1119dA7Da1D913D1C4D2B7c461115433A` |
| Sonic 146 | 2 / 1439 | 2 / 944 | – | – |
| X Layer 196 | 3 / 4913 | 3 / 4578 | 1 / 3695 | `0xe538905cf8410324e03A5A23C1c177a474D59b2b` |
| ZKsync Era 324 | 2 / 1267 | 2 / 1386 | – | – |
| World Chain 480 | 2 / 979 | 2 / 1068 | 1 / 2231 | `0x4200000000000000000000000000000000000006` |
| Stable 988 | 2 / 2100 | 2 / 2683 | 1 / 844 | `0x779Ded0c9e1022225f8E0630b35a9b54bE713736` |
| HyperEVM 999 | 2 / 1122 | 2 / 861 | 2 / 5002 | `0x5555555555555555555555555555555555555555` |
| Metis 1088 | 超时 | 2 / 1122 | – | – |
| Soneium 1868 | 2 / 1190 | 2 / 1077 | – | – |
| Tempo 4217 | 2 / 798 | 2 / 1300 | 2 / 5788 | `0x20C0000000000000000000000000000000000000` |
| MegaETH 4326 | 2 / 2298 | 2 / 1156 | – | – |
| Robinhood 4663 | 2 / 1067 | 2 / 3067 | 1 / 589 | `0x0Bd7D308f8E1639FAb988df18A8011f41EAcAD73` |
| Mantle 5000 | 2 / 1954 | 2 / 1564 | – | – |
| Arc 5042 | 2 / 661 | 2 / 615 | 1 / 2772 | `0x3600000000000000000000000000000000000000` |
| Base 8453 | 2 / 687 | 2 / 702 | 1 / 3980 | `0x4200000000000000000000000000000000000006` |
| Plasma 9745 | 2 / 442 | 2 / 1500 | – | – |
| Arbitrum One 42161 | 2 / 921 | 2 / 671 | 1 / 1290 | `0x82aF49447D8a07e3bd95BD0d56f35241523fBab1` |
| Celo 42220 | 2 / 1099 | 2 / 1107 | – | – |
| Avalanche 43114 | 2 / 754 | 2 / 2507 | – | – |
| Ink 57073 | 3 / 5837 | 2 / 2190 | – | – |
| Linea 59144 | 2 / 663 | 2 / 1077 | – | – |
| Scroll 534352 | 2 / 556 | 2 / 599 | – | – |
| Katana 747474 | 2 / 697 | 2 / 1365 | 2 / 4689 | `0xEE7D8BCFb72bC1880D0Cf19822eB0A2e6577aB62` |

### 本轮构建与分叉回归

`npm run typecheck && npm run build && npm test` 通过，514 项常规测试通过。Vite 仍有分块大于 500 kB 的提示。默认跳过的 10 项分叉测试单独启用，4 个文件 10/10 通过，耗时 353 秒。

在本机 19943、19953、19963、19973 端口各启动干净的 `anvil --hardfork osaka --fork-block-number 26717329`，核对硬分叉和链 ID。设置 `OSAKA_EULER=1 OSAKA_POOL=1 OSAKA_REPAY=1 OSAKA_FLUID=1`，执行 `npm test -- scripts/stage2 scripts/stage3-a scripts/stage3-b scripts/stage3-c --no-file-parallelism`。覆盖 7 项 Max 还款和 Euler、Aave / Spark、Fluid 杠杆。前一轮 dRPC 直连等待 Euler 尾差用例回执超时，单上游转发仍遇到 HTTP 429。最终轮用临时本地只读转发器缓存固定分叉读取并回退上游，Sentio 在 Node 环境出现连接失败后由 thirdweb 提供归档读取。此转发器不参与应用或浏览器测试。交易只发给本地 Anvil。

### 授权预检时效

[预检](../app/lib/tx/preflight.ts) 按读取顺序逐个尝试，在同一端点并行请求最新区块和组合模拟。即使首选端点不支持模拟，也保留本轮读到的最新有效高度。模拟构造一个子块，用其高度减一核对父块，避免依赖合成时间戳。

- 设出块间隔为 T。候补链头和模拟父块相对已读最高有效区块最多落后 `max(2, ceil(12 秒 / T))` 块。一个以太坊时隙的窗口能容纳请求抖动，仍可拒绝实测落后 186–197 秒的旧模拟。模拟请求可能稍晚到达节点，因此允许父块领先并行读取的链头。
- 预检按 2026-12-27 同一端点相隔 100 块的时间戳估算 T。Base 每块 200 毫秒，容许落后 60 块。Arbitrum One、World Chain、X Layer、BNB 分别容许 42、6、12、27 块。未采样的链优先使用 viem 的 `blockTime`，缺值时按 1 秒计算。
- 真实链头时间与本机时间偏差最多为 `max(10 秒, 3 × T)`，防止所有节点同步停滞。Ethereum 沿用 12 秒时隙，允许三个时隙共 36 秒。
- 过期或无法核对时换下一个端点，全部不合格则停止授权。有效模拟中的回滚直接停止。只有所有端点链头有效且模拟均明确返回数值 -32601 时，普通授权才可在授权后单独模拟业务调用。原子 Max 还款始终需要有效的整批模拟。

## 扩链时的浏览器与首屏记录（对照 96a5b2f）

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

## 扩链时的交易和 Dashboard 回归记录

第二阶段保留基线[协议和网络范围](../app/lib/protocols/verified.ts)。详情页按协议、链和产品标识匹配目录，操作面板继续执行原有链上核验和风险限制。[2A 分叉记录](MULTI_PROTOCOL_2A_FORK.md) 和 [2B 分叉记录](MULTI_PROTOCOL_2B_FORK.md) 记录抽测样本。新增的 Euler HyperEVM、Spark Vault V2 仍只读。第三阶段继续限定已验证的 Ethereum 路径。

撤销已有 ERC-20 授权独立于交易范围。只读网络在执行层只允许单独的 `approve(spender, 0)`。[归属检查](../app/lib/tx/spender.ts) 对照链上的协议工厂、池 Provider、固定部署地址或已解析的协议目录记录。目录故障且没有可信记录时隐藏该 spender 的撤销按钮并说明原因。自定义 ERC-4626 的 `asset()` 和正额度不能证明协议归属。发送前重新核对目录或注册表，复读账户对该 spender 的链上额度，只有正额度才发送独立撤销，确认后再核对归零结果。

第三轮生产构建回放中，Plasma 和 Ethereum 上未收录的 Fluid 金库在空目录和 HTTP 503 下均无撤销按钮。同一地址补入 Plasma 测试目录且资产匹配后可见撤销。Gnosis Aave USDC 在点击时额度已归零的情况下没有发送请求，正额度时仅向测试钱包请求一次对目录 Pool 的零额度授权。13 条新增链逐一验证了只读入口。

扩链阶段在 Ethereum 区块 26717329 的本地 Osaka Anvil 分叉上通过 10 项测试。第二阶段覆盖 Aave、Spark、Lista、Euler、Euler 尾差、Fluid、Morpho 的 Max 还款。第三阶段覆盖 Euler、Aave / Spark 和 Fluid。归档节点直连出现 TLS 中断，完整通过的一轮经本地只读转发器重试同一 dRPC 端点。另在区块 26716021 通过 Morpho DAI / sDAI 开仓和完全退出测试。仅向本地分叉发送交易。

固定时间和持仓响应回放 Dashboard 的 26 个用例，对比 Morpho 汇总区、表格行和告警。屏蔽外部图片，Merkl 使用空响应，其他协议的实时发现不在该基线内。以下列出原始文本差异，统一品牌名和空白后，所有用例的金额、健康因子、行顺序和告警均一致。

| 差异 | 用例 |
|---|---|
| 品牌和链图标引入的行内换行 | `supply-ok`, `m-ok`, `mix-ok`, `debt-ok`, `loading`, `debt-oracle`, `debt-noprice`, `two-ok`, `two-oracle`, `two-both-oracles`, `two-missing`, `m-chain`, `v-ok`, `v-v1`, `v-v2`, `v-rpc`, `v-chain` |
| 仅品牌 | `debt-read503`, `m-users`, `v-both`, `v-batch` |
| 仅行内换行，截取范围不含品牌 | `isolate-ok`, `isolate-oracle`, `isolate-usdc` |
| 原文一致 | `isolate-rest`, `isolate-market` |
