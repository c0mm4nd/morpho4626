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

2026-12-27（新加坡时间）核对[运行配置](../app/lib/rpcTransport.ts)。下表每个 URL 的链接都指向列出该地址的链方文档或提供方公共服务页。核对的是公开、免密钥的使用入口。共享节点仍有限流和方法限制，公开列表不保证生产容量、持续授权或底层节点独立。仅出现在第三方聚合列表或能返回 HTTP 200 的地址不纳入。

| 网络和链 ID | 首选及依据 | 第二项及依据 | 第三项及依据 |
|---|---|---|---|
| Ethereum 1 | [`https://ethereum-rpc.publicnode.com`](https://ethereum.publicnode.com/) | [`https://eth.drpc.org`](https://drpc.org/chainlist) | [`https://rpc-eth.blockmachine.io`](https://blockmachine.io/docs/ethereum-rpc) |
| OP Mainnet 10 | [`https://mainnet.optimism.io`](https://docs.optimism.io/op-mainnet/network-information/connecting-to-op) | [`https://optimism-rpc.publicnode.com`](https://optimism.publicnode.com/) | [`https://rpc-optimism.blockmachine.io`](https://blockmachine.io/docs/optimism-rpc) |
| BNB Smart Chain 56 | [`https://bsc-rpc.publicnode.com`](https://bsc.publicnode.com/) | [`https://bsc-dataseed.bnbchain.org`](https://docs.bnbchain.org/bnb-smart-chain/developers/json_rpc/json-rpc-endpoint/) | [`https://rpc-bsc.blockmachine.io`](https://blockmachine.io/docs/bnb-chain-rpc) |
| Gnosis 100 | [`https://rpc.gnosischain.com`](https://docs.gnosischain.com/tools/wallets/metamask/) | [`https://gnosis-rpc.publicnode.com`](https://gnosis.publicnode.com/) | [`https://gnosis.drpc.org`](https://drpc.org/chainlist) |
| Unichain 130 | [`https://unichain-rpc.publicnode.com`](https://unichain.publicnode.com/) | [`https://unichain.drpc.org`](https://drpc.org/chainlist) | [`https://mainnet.unichain.org`](https://docs.unichain.org/docs/technical-information/network-information) |
| Polygon 137 | [`https://polygon-bor-rpc.publicnode.com`](https://polygon.publicnode.com/) | [`https://rpc-polygon.blockmachine.io`](https://blockmachine.io/docs/polygon-rpc) | [`https://public.1rpc.io/matic`](https://www.1rpc.io/ecosystem/polygon) |
| Monad 143 | [`https://rpc3.monad.xyz`](https://docs.monad.xyz/developer-essentials/network-information) | [`https://rpc2.monad.xyz`](https://docs.monad.xyz/developer-essentials/network-information) | [`https://rpc.monad.xyz`](https://docs.monad.xyz/developer-essentials/network-information) |
| Sonic 146 | [`https://rpc.soniclabs.com`](https://docs.soniclabs.com/sonic/build-on-sonic/getting-started) | [`https://sonic-rpc.publicnode.com`](https://sonic.publicnode.com/) | [`https://sonic-json-rpc.stakely.io`](https://docs.stakely.io/public-nodes/public-endpoints) |
| X Layer 196 | [`https://rpc.xlayer.tech`](https://web3.okx.com/onchainos/dev-docs/xlayer/developer/rpc-endpoints/rpc-endpoints) | [`https://xlayer.drpc.org`](https://drpc.org/chainlist) | [`https://rpc.nodeflare.app/xlayer/public`](https://nodeflare.app/chains/xlayer) |
| ZKsync Era 324 | [`https://mainnet.era.zksync.io`](https://docs.zksync.io/zksync-network/zksync-era/network-details) | [`https://public.1rpc.io/zksync2-era`](https://www.1rpc.io/ecosystem/zksync) | [`https://zksync.drpc.org`](https://drpc.org/chainlist) |
| World Chain 480 | [`https://worldchain-mainnet.g.alchemy.com/public`](https://docs.world.org/world-chain/quick-start/info) | [`https://rpc.swiftnodes.io/rpc/worldchain`](https://swiftnodes.io/public-rpc/world-chain) | — |
| Stable 988 | [`https://rpc.stable.xyz`](https://www.stable.xyz/docs/en/reference/mainnet-information) | [`https://stable-evm-rpc.publicnode.com`](https://stable.publicnode.com/) | — |
| HyperEVM 999 | [`https://hyperliquid-rpc.publicnode.com`](https://hyperliquid.publicnode.com/) | [`https://hyperliquid.drpc.org`](https://drpc.org/chainlist) | [`https://rpc.hyperliquid.xyz/evm`](https://hyperliquid.gitbook.io/hyperliquid-docs/for-developers/hyperevm) |
| Metis 1088 | [`https://metis-rpc.publicnode.com`](https://metis.publicnode.com/) | [`https://metis.drpc.org`](https://drpc.org/chainlist) | [`https://andromeda.metis.io/?owner=1088`](https://docs.metis.io/andromeda/dapp/infra/rpcs) |
| Soneium 1868 | [`https://soneium-rpc.publicnode.com`](https://soneium.publicnode.com/) | [`https://soneium.drpc.org`](https://drpc.org/chainlist) | [`https://rpc.soneium.org`](https://docs.soneium.org/docs/builders/overview) |
| Tempo 4217 | [`https://tempo-rpc.publicnode.com`](https://tempo.publicnode.com/) | [`https://tempo-mainnet.drpc.org`](https://drpc.org/chainlist) | [`https://rpc.tempo.xyz`](https://tempo.com/docs/get-started/connect-to-tempo) |
| MegaETH 4326 | [`https://mainnet.megaeth.com/rpc`](https://docs.megaeth.com/user-guide/connect) | [`https://megaeth.drpc.org`](https://drpc.org/chainlist) | — |
| Robinhood Chain 4663 | [`https://robinhood-rpc.publicnode.com`](https://robinhood.publicnode.com/) | [`https://rpc-robinhood.blockmachine.io`](https://blockmachine.io/docs/robinhood-rpc) | [`https://robinhood.drpc.org`](https://drpc.org/chainlist) |
| Mantle 5000 | [`https://rpc.mantle.xyz`](https://docs.mantle.xyz/network/for-users/how-to-guides/connecting-wallet-to-mantle-network) | [`https://mantle-rpc.publicnode.com`](https://mantle.publicnode.com/) | [`https://rpc-mantle.blockmachine.io`](https://blockmachine.io/docs/mantle-rpc) |
| Arc 5042 | [`https://arc-rpc.publicnode.com`](https://arc.publicnode.com/) | [`https://rpc-arc.blockmachine.io`](https://blockmachine.io/docs/arc-rpc) | [`https://rpc.mainnet.arc.io`](https://docs.arc.io/arc/references/connect-to-arc) |
| Base 8453 | [`https://base-rpc.publicnode.com`](https://base.publicnode.com/) | [`https://rpc-base.blockmachine.io`](https://blockmachine.io/docs/base-rpc) | [`https://base.drpc.org`](https://drpc.org/chainlist) |
| Plasma 9745 | [`https://rpc.swiftnodes.io/rpc/plasma`](https://swiftnodes.io/public-rpc/plasma) | [`https://rpc.plasma.to`](https://www.plasma.org/docs/plasma-chain/network-information/connect-to-plasma) | — |
| Arbitrum One 42161 | [`https://arb1.arbitrum.io/rpc`](https://docs.arbitrum.io/build-decentralized-apps/reference/node-providers) | [`https://arbitrum-one-rpc.publicnode.com`](https://arbitrum.publicnode.com/) | [`https://arbitrum.drpc.org`](https://drpc.org/chainlist) |
| Celo 42220 | [`https://celo-rpc.publicnode.com`](https://celo.publicnode.com/) | [`https://celo-json-rpc.stakely.io`](https://docs.stakely.io/public-nodes/public-endpoints) | [`https://forno.celo.org`](https://docs.celo.org/network) |
| Avalanche 43114 | [`https://avalanche-c-chain-rpc.publicnode.com`](https://avalanche.publicnode.com/) | [`https://api.avax.network/ext/bc/C/rpc`](https://build.avax.network/docs/rpcs/c-chain) | [`https://avalanche.drpc.org`](https://drpc.org/chainlist) |
| Ink 57073 | [`https://rpc-gel.inkonchain.com`](https://docs.inkonchain.com/general/network-information) | [`https://ink-rpc.publicnode.com`](https://ink.publicnode.com/) | [`https://rpc-qnd.inkonchain.com`](https://docs.inkonchain.com/general/network-information) |
| Linea 59144 | [`https://linea-rpc.publicnode.com`](https://linea.publicnode.com/) | [`https://rpc.linea.build`](https://docs.linea.build/network/build/connect) | [`https://linea.drpc.org`](https://drpc.org/chainlist) |
| Scroll 534352 | [`https://rpc.scroll.io`](https://docs.scroll.io/en/developers/) | [`https://scroll-rpc.publicnode.com`](https://scroll.publicnode.com/) | [`https://scroll.drpc.org`](https://drpc.org/chainlist) |
| Katana 747474 | [`https://rpc.katana.network`](https://docs.katana.network/katana/technical-reference/network-information/) | [`https://katana.drpc.org`](https://drpc.org/chainlist) | [`https://rpc.katanarpc.com`](https://docs.katana.network/katana/technical-reference/network-information/) |

### 提供方覆盖与选择

共 83 个地址。25 条链各有三项，4 条链各有两项。按对外服务名统计覆盖链数，同一链两个官方域名只计一条链。Ink、Katana 各有两个链方列出的入口，均用另一家服务隔开。Monad 按[官方表](https://docs.monad.xyz/developer-essentials/network-information)标注的运营方计数。未核定聚合服务的实际后端或不同域名间的故障隔离。

| 提供方 | 覆盖链数 | 首选链数 |
|---|---:|---:|
| 各链官方入口合计 | 23 | 12 |
| PublicNode | 22 | 14 |
| dRPC | 17 | 0 |
| Blockmachine | 8 | 0 |
| 1RPC | 2 | 0 |
| Stakely | 2 | 0 |
| SwiftNodes | 2 | 1 |
| Alchemy | 1 | 1 |
| Ankr | 1 | 1 |
| Goldsky Edge | 1 | 0 |
| Monad Foundation | 1 | 0 |
| NodeFlare | 1 | 0 |

- 优先采用链官方列表及 [PublicNode](https://publicnode.com/)。BNB 恢复 PublicNode 首选。没有找到覆盖原裸 URL 的明确公开说明，移除了 Sentio 和 thirdweb。dRPC 依据[服务商自己的公共地址列表](https://drpc.org/chainlist)，只作后备，不套用注册套餐的配额。Blockmachine 按各链文档的免密钥档使用。
- Unichain、Monad Foundation、Metis、Soneium、Tempo、Plasma 的官方文档提示生产或高负载应另选服务，均只作末位。未选用 [Base 受限入口](https://docs.base.org/get-started/connect-to-base)。[SwiftNodes](https://swiftnodes.io/pricing) 的两个公共页明确标出自家免密钥 URL，共享限速 2 请求/秒，不支持批量，抽样日志请求返回 403。当前 Euler 历史日志查询只在 Ethereum 使用。
- 复核及此前筛选中，World Chain 和 Stable 的 dRPC 曾返回错误码 19，World Chain 的 [1RPC](https://www.1rpc.io/ecosystem/world-chain) 需要开发者套餐。Plasma 另测的网关未得到可用的公开读取，MegaETH 未确认第三个符合依据且可用的独立服务。这四链各留两项。World Chain 的 Alchemy 是[官方公开服务](https://www.alchemy.com/rpc/worldchain)，单发模拟遇到过跨域错误，应用的读头与模拟合批成功。
- X Layer 两个官方 URL 均曾返回模拟方法不可用。保留一个，第二项 dRPC 和末位 NodeFlare 都已实测组合模拟。按 [NodeFlare 公共限额](https://nodeflare.app/docs/rate-limits)，每 IP 10 秒内 50 次、每日 20000 次，批内逐项计数。Monad 首选 Ankr、末位 Monad Foundation 也均通过。任一节点超时或缺失合格链头都不能作为跳过预检的依据。服务抖动仍可能导致交易被拒绝。

### 超时、重读与隐私

- [Settings](../app/routes/settings.tsx) 的自定义 URL 仅存本机，置于公共表之前，按解析后的 URL 去重。只允许 HTTPS 和本机开发用的 HTTP localhost、127.0.0.1。更改或 Reset 后须点 Save and reload。公共后备可收到所查账户地址和调用数据，切换节点后也会传递模拟请求。
- 两层 transport 均关闭自动重试和动态排名。普通请求依次使用 4 / 10 秒、4 / 6 / 10 秒或 4 / 6 / 8 / 10 秒，计入读取响应体，单次遍历预算分别为 14、20、28 秒。包括自定义节点在内最多四项。预算不含事件循环调度、浏览器后台节流或上层重读。保留 viem 对执行回滚等错误的终止规则。
- HTTP 合批以 JSON-RPC 方法数计，等待 0 ms。自定义、1RPC、SwiftNodes 单发，Blockmachine 和 dRPC 每批最多 3 项，其他入口最多 5 项。这些是客户端上限。协议持仓仍按 4096 字节分组。对同链同批 `allowFailure` 缺失项，保留成功项和原区块参数，750 ms 后只补读缺失项一次，最多再等 12 秒。仍缺失时保留 Unknown 和 Retry。等待截止后，已发出的底层请求可能继续到自身超时。
- [组合预检](../app/lib/tx/preflight.ts) 每节点并行读头和模拟，独立限时 4 秒。两至四项分别最多等待 8、12、16 秒。首次换节点时显示“正在切换节点复核交易，尚未发送授权”，结束恢复原步骤名。普通授权和原子还款都保留原有时效与失败关闭规则，见下文。

### 读取路径核对

| 入口 | 实际链上读取 |
|---|---|
| [useChainReads](../app/lib/morpho-api/onchain.ts)、市场及金库、Lista、Spark | `useConfig` 取得同一配置，`readContracts` 或 `multicall` 按链执行 |
| [各协议持仓](../app/lib/protocols/positions/shared.ts)、[Dashboard](../app/lib/dashboard/useDashboard.ts)、[Merkl](../app/components/rewards/MerklRewards.tsx) | wagmi 的合约读取和字节码检查，目录、价格、奖励等 HTTP API 保持原入口 |
| 借贷、兑换、杠杆、[Euler 日志](../app/lib/leverage/euler/operators.ts)、Morpho SDK | wagmi hooks、actions 或调用方传入的公共客户端，SDK 不自建远程 HTTP 客户端 |
| [交易流程](../app/lib/tx/useTxFlow.ts)、[原子还款](../app/lib/tx/atomic.ts) | 公共读取和回执来自同一配置，签名与钱包能力查询继续使用钱包。预检是应用中唯一直接创建公共客户端的地方，按需复用同一 fallback 内的子 transport，保留每一项错误 |
| 本地测试 | 分叉脚本只连回环 Anvil，测试替身不走生产 RPC |

### 修复验证

2026-12-27 在 Chromium 中从本机生产预览来源发起真实跨域请求，未关闭 CORS。使用复核脚本加载本次的 `rpcTransport` 和 `simulateFresh`，每组两链，无钱包签名或广播。

- 阻断首选的 `eth_chainId`，其余发往公共节点。最终配置首轮 28/29 链返回对应链 ID，23 条从第二项恢复，5 条从第三项恢复。Plasma 仅有的后备在 10005 ms 超时，单链补测依次为 10008 ms 超时、1517 ms 成功、2617 ms 成功。该入口仅适合末位，时延风险仍在。此前仅 Monad、X Layer 末位不同的版本曾 29/29 通过，Plasma 当时耗时 3295 ms。
- 对 16 条可交易链，用临时地址在同一模拟状态中执行 ERC-20 `approve(7)` 和 `allowance`。仅计返回 1 和 7 的有效组合，跳过不计成功。最终轮 16/16 通过，12 条用首选，4 条用第二项，0 条用第三项。
- 在更换 X Layer、Monad 末位之前，四轮分别通过 15、15、13、14 条。X Layer 四次均未能在限时内从 dRPC 完成模拟，两项官方服务都返回方法不可用。Monad 有一次 Ankr 超时，两个后备均未给出合格模拟。Ethereum 和 Arc 也各出现一次失败。均按原规则停止。对新增的 NodeFlare 和 Monad Foundation 单独运行组合预检，分别在 1512 和 784 ms 返回 1 和 7。

下表数值为成功端点位次 / 整次用时（毫秒），停止表示用尽候选，— 表示只读链。

| 链 ID | 阻断首选 | 组合预检 | 预检代币 |
|---|---|---|---|
| 1 | 3 / 7530 | 1 / 1110 | `0xA0b86991c6218b36c1d19D4a2e9Eb0cE3606eB48` |
| 10 | 3 / 8252 | 2 / 5069 | `0x0b2C639c533813f4Aa9D7837CAf62653d097Ff85` |
| 56 | 2 / 860 | 1 / 1320 | `0xbb4CdB9CBd36B01bD1cBaEBF2De08d9173bc095c` |
| 100 | 3 / 7366 | — | — |
| 130 | 2 / 750 | 1 / 917 | `0x078D782b760474a361dDA0AF3839290b0EF57AD6` |
| 137 | 3 / 12776 | 1 / 1176 | `0x2791Bca1f2de4661ED88A30C99A7a9449Aa84174` |
| 143 | 2 / 1038 | 1 / 2390 | `0x00000000eFE302BEAA2b3e6e1b18d08D69a9012a` |
| 146 | 2 / 1717 | — | — |
| 196 | 2 / 756 | 2 / 1897 | `0xB6CEceAB302E2E4948951eE7843FC24E92933061` |
| 324 | 2 / 1452 | — | — |
| 480 | 2 / 7381 | 1 / 1158 | `0x79A02482A880bCE3F13e09Da970dC34db4CD24d1` |
| 988 | 2 / 1916 | 1 / 2443 | `0x779Ded0c9e1022225f8E0630b35a9b54bE713736` |
| 999 | 2 / 793 | 1 / 989 | `0xB8CE59FC3717ada4C02eaDF9682A9e934F625ebb` |
| 1088 | 2 / 876 | — | — |
| 1868 | 2 / 1012 | — | — |
| 4217 | 2 / 1363 | 1 / 834 | `0x20C0000000000000000000000000000000000000` |
| 4326 | 2 / 1051 | — | — |
| 4663 | 2 / 3055 | 2 / 6532 | `0x5fc5360D0400a0Fd4f2af552ADD042D716F1d168` |
| 5000 | 3 / 8159 | — | — |
| 5042 | 2 / 2673 | 1 / 921 | `0x3600000000000000000000000000000000000000` |
| 8453 | 2 / 3103 | 2 / 6084 | `0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913` |
| 9745 | 停止 / 10005 | — | — |
| 42161 | 2 / 963 | 1 / 1379 | `0xaf88d065e77c8cC2239327C5EDb3A432268e5831` |
| 42220 | 2 / 4969 | — | — |
| 43114 | 2 / 949 | — | — |
| 57073 | 2 / 1052 | — | — |
| 59144 | 2 / 1107 | — | — |
| 534352 | 2 / 785 | — | — |
| 747474 | 2 / 850 | 1 / 1000 | `0x203A662b0BD271A6ed5a60EdFbd04bFce608FD36` |

### 慢响应与失败状态

- 对 Polygon、Monad、Metis 同时阻断第一项，给所有后备注入延迟 4.65 秒的正确链 ID。三链均在第二项恢复，分别用时 4662、4669、4659 ms。
- Dashboard 只拦截 Avalanche spUSDC 的 `balanceOf`。首选阻断，第二项延迟 4.65 秒返回合法的 Multicall3 零余额，20 秒时无该笔 Unknown。首轮三项均失败、第二轮恢复时也能自动清除提示。持续失败时仅两轮共六次请求，20 秒时仍见 “Spark deposits on Avalanche · Unknown · some reads failed” 和 Retry。
- [传输测试](../app/lib/rpc.test.ts) 模拟立即给响应头、正文停滞，验证普通三、四项预算和延迟 4.65 秒正文。预检正文全部停滞时，另用真实计时器测得 12011、16006 ms，均拒绝授权。[持仓测试](../app/lib/protocols/acceptance.test.ts) 覆盖仅补缺失项、有效零值、取消、失败和补读截止。[交易流程测试](../app/lib/tx/useTxFlow.test.ts) 核对切换提示的出现和恢复。
- 375 × 800 预览中 Settings 有 29 个输入和 83 项列表，无水平溢出。外部 HTTP、错误格式和带凭据 URL 被拒绝。带查询参数的 HTTPS 可保存和重载，Reset 后存储不变，保存重载后清空。自定义值绑定 React 输入框的 value，列表用文本节点渲染。

### 浏览器性能对照 c3e45ab

生产构建，Chromium 1440 × 920，每页使用新上下文冷启动，观察 20 秒。Markets、Vaults 使用 `?network=all`，Dashboard 观察 `0xd8da6bf26964af9d7eed9e03e53415d37aa96045`。首个金额按表格中首次出现美元数值计。方法数计入 HTTP 合批中的每一项，含失败与回退。

| 页面 | 首个金额 ms 旧 → 新 | RPC HTTP 旧 → 新 | 方法数旧 → 新 | 20 秒时行数旧 → 新 |
|---|---:|---:|---:|---:|
| Markets | 1435 → 1796 | 60 → 31 | 60 → 70 | 838 → 838 |
| Vaults | 1270 → 1156 | 65 → 41 | 65 → 67 | 567 → 567 |
| Dashboard | 1446 → 935 | 42 → 31 | 42 → 42 | 5 → 5 |

最终配置三页合计 RPC HTTP 从 167 到 103（-38.3%），方法数从 167 到 179（+7.2%），浏览器记录的 RPC 中止从 1 到 6。两版均无未捕获的页面异常。基线 Dashboard 在 20 秒时仍有持仓在加载，最终版三页均无加载或读取失败提示。

在只差 Monad、X Layer 末位的前一版，两轮对照合计 HTTP 339 → 245，方法数 339 → 434，中止 5 → 51。第一轮新版 Vaults 有 24 次请求中止。新版有一轮 Markets 和一轮 Dashboard 在 20 秒时仍在加载，基线也有一次 Dashboard 显示 BNB Lista 未知。单独复测新版 Markets 和 Dashboard 时，加载提示分别在 16.1 和 18.0 秒消失。部分早期采样与其他测试同时进行，结果包含共享网络波动。行数不能证明逐字段完整，样本不足以推断长期速度。

### 构建和 Osaka 分叉

`npm run typecheck`、`npm run build` 通过。Vite 仍提示部分分块超过 500 kB。以太坊主网区块 26717329，启动四个 `anvil --hardfork osaka`，用 `anvil_nodeInfo` 核对 Osaka、链 ID 和分叉高度。启用 `OSAKA_EULER=1 OSAKA_POOL=1 OSAKA_REPAY=1 OSAKA_FLUID=1` 运行全部 Vitest，44 个文件 531/531 通过，含 10 项分叉。复用复核者固定区块的本机只读缓存和转发器，缺失读取由公共归档补齐。交易只发给本地 Anvil。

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
