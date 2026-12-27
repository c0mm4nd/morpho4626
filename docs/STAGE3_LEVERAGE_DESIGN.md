# 第三阶段杠杆设计与 Osaka 分叉验证

基线为第二阶段验收通过的 `0824773`。本次只验证官方已部署合约的组合。先按[成交规则](MULTI_PROTOCOL_PLAN.md)筛选路线，再决定 UI 能展示哪些操作。**五个协议都完成了真实换币的正向三步，Lista 另有一笔成功但留下债务的反例，不能开放这条全退。**

| 顺序 | 建议的最小范围 | 钱包要求与审核点 |
|---|---|---|
| 1 | Euler v2，Ethereum eWETH-2 / eUSDC-2，EVC 延迟检查，直连 V2 交易对 + SwapVerifier | 普通 EOA 可用。直连价格不佳时放弃报价。官方 Swapper 分支有大额常驻授权问题 |
| 2 | Aave v3 Core，WETH / USDC，低倍循环。另有已验证的 Morpho 闪贷部分去杠杆 | 已有原子批处理能力的钱包。只开单一抵押、单一可变债务子集 |
| 3 | SparkLend，独立确认 Pool 参数后复用上一项的无闪贷路径 | 同上。不能将 Aave 迁移适配器指向 Spark |
| 4 | Fluid T1 #14，已有 NFT 上加减杠杆 | 钱包必须是 owner。新 NFT 先独立建仓。费率变动缺少链上限价 |
| 5 | Lista BNB BTCB / USD1 | 仅作研究。若三项必须一起上线，整组暂缓 |

## 共同设计

### 确认、模拟和成交

- 保留现有杠杆面板、确认页、风险输入、交易步骤和撤销入口。在 `useLeverageEngine` 与执行器之间引入按协议区分的计划。共用字段包括链、账户、市场或池、所有 spender、收款人、资产、固定输入、报价、费用、最差头寸、滑点、过期时间和调用序列。分支保存 Pool 的全账户快照、Lista 的市场和份额、Fluid 的 NFT 和原始仓位、Euler 的前缀和子账户。复用 [outcomes](../app/lib/tx/outcomes.ts) 与 [risk](../app/lib/leverage/risk.ts) 的整数规则，解耦 `AccrualPosition` 和 Morpho 专用签名。UI 按钱包能力、方向和最差可执行金额启用，不能把普通多笔发送当成原子批次。
- 每次确认固定一个比较基准。单区块取数，完成最后一次定价、编码和模拟后重读链、账户、仓位及授权。每次授权、permit、委托签名和最终发送前均重建并比对，包括已有精确授权时的首次签名。签名前新增借款、份额或抵押变化需要重确认，纯指数计息单独计量。能用 `eth_simulateV1` 时连同准备交易模拟，缺失时必须在准备后完整模拟。失败、状态不全、链切换、报价过期均停止。不得在授权回执后重置基准。
- 记 C 为抵押，D 为债务币，U 为钱包，S 为自有投入，B 为新本金，X 为卖出的 C，R 为目标还款，Q 为输出报价，M 为最小输出，K 为全还预算。固定输入逐项相等。只开放明确的输入语义，派生卖量在确认后也冻结。若指定卖出 X，固定 X，显示还款与返现。若指定还 R，反算并锁定 X，要求最坏净输出覆盖 R。Pool 封顶还款按第二阶段显示请求上限和实际扣款。禁止静默改为部分成交。全退指目标债务为零并取回剩余抵押，保留抵押的全还需独立证明。
- 按最小单位向下取损失预算 `L(x,b)=floor(x*b/10000)`。收到的份额、可赎回资产、成交净输出分别不少于确认值减 L(x,1)，花掉的份额不超过确认值加 L(x,1)。M 同时满足用户滑点、上述下限和偿债需要。不能按新报价再放宽一次。全还 K = 确认清偿成本 + L(成本,10)，只容纳旧债利息。新本金独立校验，新增借款费率、绝对费用、闪贷费、路由费逐项不许增加。舍入按新指数、份额、tick 明算，不挪用利息预算。相同资产多腿不允许用一腿的改善抵销另一腿恶化。
- 模拟最坏输出、最大旧债、所有中间取款和最终状态。HF 用清算口径，LTV 用未折扣的债务价值 / 抵押价值。不同币种先按各自 oracle 单位和 decimals 对齐。无债务按 HF 无穷、LTV 0 处理。用户 min HF、max LTV 永不放宽，最终 HF 还须 ≥ 确认 HF − L(HF,1)。低于 1.05 须专门风险确认，从上方跌破须重新确认，低于 1.0 禁止。中间状态须通过协议当步检查，EVC 允许同批暂时不健康。**链上保证有边界**。DEX 下限、协议偿付能力、债务上限或清债哨兵按下文执行。普通批处理不能读取返回值再断言任意 HF/LTV、费用或份额价格，确认页明确哪些约束只到签名前。要求入块时也强制这些自定义阈值的模式应禁用。回执检查不能替代链上回退。
- 任一子调用失败整批回退，禁用 allowFailure、skipRevert、try 模式。仅允许经过核验的代币和 selector，排除扣税、变基底层、回调代币、可静默返回 false 的支付及原生币。钱包对每个 token/spender 只复用相等额度，否则先归零再精确授权，确认准备回执。批内执行 `approve(预算) → 消费 → approve(0)`，模拟并读回。独立准备交易的剩余权限在成功、失败、拒签后均可单独清理，未清理明确告警。每笔比对事件发出者、用户、付款人、收款人、实际转账、债务及仓位，不用余额差代替利息或本金。保留 mined revert 的原始哈希。
- 共享地址在操作前后按 token 记账，历史余额不算用户收益、偿债资金或滑点缓冲。无法保证按差额转出的共享路径，首发要求涉及的余额为零，遇到历史余额拒绝，仍需防签名后捐赠。真实回款单列本次差额和历史额外转入。所有临时授权和本次中转净残余必须归零。协议本身持有的存款、交易对储备、仓位份额与用户钱包返现分别记录。

### 两类执行方式

**钱包原子批处理**用于前述四个非 Euler 协议。原型对空白随机账户在本地用 [MetaMask 1.3.0 官方实现](https://github.com/MetaMask/smart-accounts-kit/blob/main/packages/delegation-deployments/src/contractAddresses.ts) `0x63c0c19a282a1B52b07dD5a65b58948A07DAE32B`，自调用 [execute](https://github.com/MetaMask/delegation-framework/blob/main/documents/EIP7702DeleGator.md)，batch/default 模式。U 始终是各合约看到的调用者，授权、交易和清零在同一批内。两链实现代码哈希分别记录，不能仅凭地址跨链信任。设置与清除代码是两笔额外测试准备和清理交易。[EIP-7702](https://eips.ethereum.org/EIPS/eip-7702) 的代码指定会持续存在，执行回退不会自动撤销。**产品不代用户开通或更换账户代码**。仅接受已支持原子执行且能在模拟中确认 caller、失败语义与资金归属的钱包，检查 [EIP-5792](https://eips.ethereum.org/EIPS/eip-5792) 能力、要求 atomicRequired 并跟踪最终回执。钱包拒绝原子性就禁用。

低倍循环先存 S，再借 B、卖 B、回存固定 M，超过 M 的 C 到钱包。反向先取 X、卖 X、还 R 或全还，剩余 D 到钱包。每步都必须独立可行。**不能按最终 HF 推断可先取 X**。先按可借和可取上限缩小可选区间，用户超出则禁用。多轮循环、高杠杆解套需要独立报价、费用和回归，本次只做单轮。Euler 用 EVC 独立执行。

**闪贷与聚合器**。根据 [Bundler3](https://github.com/morpho-org/bundler3/blob/main/src/Bundler3.sol) 和 [GA1](https://github.com/morpho-org/bundler3/blob/main/src/adapters/GeneralAdapter1.sol)，外层 `multicall → GA1.morphoFlashLoan(D,F,abi.encode(inner)) → Morpho.flashLoan → GA1.onMorphoFlashLoan → Bundler3.reenter(inner)`，callbackHash 绑定编码后的 inner，回调结束前 GA1 须有 F，Morpho 原额拉回，无 premium。外层最后 sweep。先读 Morpho 的 D 余额。**不能给公开的 Bundler3 任何用户 allowance 或信用委托**。GA1 只接受绑定 Morpho 的回调，没有通用 Pool、Fluid、Lista 入口。

复用 [Velora 校验器](../app/lib/swap/velora.ts) 的 exact-in ABI、受益人、金额与偏移验证，进一步校验内层池、路径方向、价格、partner 和费用。给 [ParaswapAdapter](https://github.com/morpho-org/bundler3/blob/main/src/adapters/ParaswapAdapter.sol) 定价时 userAddress 设为该 adapter，固定输入 `sellEntireBalance=false`。资金先转至 adapter，`sell(Augustus,data,C,D,false,offsets,receiver)`，验证注册表、实际卖量上限和买量下限，输出差额到 receiver，两币余款同批扫回 U。adapter 内部对 Augustus 临时 max 后清零，GA1 → Morpho 是二阶段已列明的协议常驻授权。该 sell 只保证最多卖出，故精确卖出还需选能保证耗尽输入的路径。V3 极端流动性边界可能只成交部分，签前检查池深度和实际 input delta，排除此类报价，严格要求入块时硬保证的固定卖量仅选可强制精确成交的路径。无 Bundler3 或无对应 adapter 的链，不拼接其他链地址。钱包直连 Augustus 须按 U 重建，不能转用 adapter 报价。

### 公用合约出处

以太坊 chain 1，BNB Chain 56。以下是固定分叉的入口及来源。上线按链、市场、实现版本再次核验，代理升级需重新验收。日志中的测试钱包和 XOR 子账户由脚本生成，非部署地址。协议内部实现以事件发出代理及该区块的实现槽或调用轨迹为准，不作外部调用目标。

| 来源 | 部署或链上发现 |
|---|---|
| [Aave Ethereum 地址簿](https://github.com/aave-dao/aave-address-book/blob/main/src/AaveV3Ethereum.sol) 与 [Lido](https://docs.lido.fi/deployed-contracts/) | WETH `0xC02aaA39b223FE8D0A0e5C4F27eAD9083C756Cc2`，USDC `0xA0b86991c6218b36c1d19D4a2e9Eb0cE3606eB48`，wstETH `0x7f39C581F595B53c5cb19bD0b3f8dA6c935E2Ca0`，备资时 stETH `0xae7ab96520de3a18e5e111b5eaab095312d7fe84` |
| [Uniswap V3 Ethereum](https://docs.uniswap.org/contracts/v3/reference/deployments/ethereum-deployments) | Quoter `0xb27308f9F90D607463bb33eA1BeBb41C27CE5AB6`，SwapRouter `0xE592427A0AEce92De3Edee1F18E0157C05861564`。Factory `0x1F98431c8aD98523631AE4a59f267346ea31F984` 的 getPool，USDC/WETH 500 为 `0x88e6a0c2ddd26feeb64f039a2c41296fcb3f5640`，wstETH/WETH 100 为 `0x109830a1AAaD605BbF02a9dFA7B0B92EC2FB7dAa` |
| [Morpho 官方 SDK 5.23.3 地址表](https://unpkg.com/@morpho-org/blue-sdk@5.23.3/lib/esm/addresses.js)，链 1 | Morpho `0xBBBBBbbBBb9cC5e90e3b3Af64bdAF62C37EEFFCb`，Bundler3 `0x6566194141eefa99Af43Bb5Aa71460Ca2Dc90245`，GA1 `0x4A6c312ec70E8747a587EE860a0353cd42Be0aE0`，Core Migration `0xb09e40EbE31b738fbf20289270a397118707D475`，ParaswapAdapter `0x03b5259Bd204BfD4A616E5B79b0B786d90c6C38f` |
| ParaswapAdapter.AUGUSTUS_REGISTRY() 和 [Velora API](https://api.paraswap.io/prices) | 注册表 `0xa68bEA62Dc4034A689AA0F58A76681433caCa663` 对 Augustus v6.2 `0x6A000F20005980200259B80c5102003040001068` 的 isValidAugustus 为 true。分叉使用官方 transactions/1 的单跳 ABI 模板，按分叉重算 Q、M 和费档，未直接重放现时报价 |

## 1. Aave v3 Core

**地址与账户。** [官方地址簿](https://github.com/aave-dao/aave-address-book/blob/main/src/AaveV3Ethereum.sol) 的 Provider `0x2f39d218133AFaB8F2B819B1066c7E434Ad94E9e` 实读 getPool 为 `0x87870Bca3F3fD6335C3F4ce8392D69350B4fA4E2`，getPoolDataProvider 为 `0x0a16f2FCC0D44FaE41cc54e079281D84A363bECD`，getPriceOracle 为 `0x54586bE62E3c3580375aE3723C145253060Ca0C2`。Pool.getReserveData 给出 aWETH `0x4d5F47FA6A74757f35C14fD3a6Ef8E3C9BC514E8`、aUSDC `0x98C23E9d8f34FEFb1B7BD6a91B7FF122F4e16F5c`、vDebtUSDC `0x72E95b8931767C79bA4EeE721354d6E99a61D004`。下文取 mode=2，referral=0，执行合约见公用表和 Euler 表。

**已跑通的首选序列**，每行一笔 U 原子交易，所有拉币前后按共同规则授权。

1. 开仓。WETH → Pool 精确 S，`supply(C,S,U,0)`，确认自动启用抵押，`borrow(D,B,2,0,U)` 直达 U，USDC → SwapRouter 精确 B，`exactInput(D/500/C,U,deadline,B,M)`，`supply(C,M,U,0)`。本金以 Borrow 和钱包到账为准，aToken、债务按 scaled 余额及指数重算。
2. 部分。Pool.withdraw(C,X,U)，Router 反向 exactInput，minOut ≥ R，`Pool.repay(D,R,2,U)`，封顶少扣时余额留 U 并归零授权。
3. 全退。先取固定 X 换 D，minOut ≥ K。只授权 Pool K，**自己还自己** `repay(D,uint256.max,2,U)`，清理授权，再 `withdraw(C,uint256.max,U)`。实债超 K 时拉款失败，避免用有限 repay 金额冒充全还。核验两种 scaled 余额均为 0。未使用信用委托或 aToken allowance。

**已跑通的独立变体**（[flash.mjs](../scripts/stage3-poc/flash.mjs)）。

- 开仓的借款腿换成 `vDebt.approveDelegation(V,B) → V.aaveBorrowForSender(Pool,D,B,U) → approveDelegation(V,0)`。V 是 Euler 官方 [SwapVerifier 的 MigrationHelper](https://github.com/euler-xyz/evk-periphery/blob/main/src/Swaps/MigrationHelper.sol)，绑定调用者，转出本次借款差额。读回 borrowAllowance(U,V)=0。先确认无相关 EVC operator，绝不把 V 当成任意代签人。自借更简单，保留此分支作为委托兼容验证。
- 部分改用免费闪贷。U 精确 approve aWETH 给 GA1，再发公用表中的 Morpho 闪贷 F=R。回调依次为 GA1.erc20Transfer(D,迁移器,R)，[迁移器](https://github.com/morpho-org/bundler3/blob/main/src/adapters/migration/AaveV3MigrationAdapter.sol).aaveV3Repay(D,R,2,U)，GA1.erc20TransferFrom(aWETH,迁移器,X)，迁移器.aaveV3Withdraw(C,MAX,ParaswapAdapter)，adapter.sell 经 Augustus v6.2 在 Uni V3 500 卖 X，接收者 GA1。扫回 adapter 的 C 和迁移器剩余 D。Morpho 拉回 F 后 GA1 把剩余 D 给 U，U 清零 aToken 授权。分叉 X=10009740109662485，卖得 15734265，闪借与还款各 15000000，净回 734265。迁移器 → Pool 的 D 和 adapter → Augustus 的 C 都已归零。MAX 只用于空白适配器，aToken 转账舍入不足 X 会回退，超出部分须扫回。该路径先还后取，有助于初始可取不足的仓位。
- 全退仍走自还。迁移器代还只会以所持金额为上限，不能用它证明清债。若要试验 EOA 减仓，aToken 可用 `permit(U,GA1,X,deadline,v,r,s)` 随包消费，或独立精确 approve。信用委托可在部署版本支持时用 `delegationWithSig(U,V,B,deadline,v,r,s)`。检查 domain、nonce、期限、签名对应资产与 spender，任何未消费或提前提交的签名都需处理链上剩余额度及未过期签名的重放窗口。独立授权不能保证失败时原子撤权，首发不走此路径。

**费用、风险与禁用。** [Pool.flashLoanSimple](https://github.com/aave-dao/aave-v3-origin/blob/main/src/contracts/protocol/libraries/logic/FlashLoanLogic.sol) 要求 receiver 实现 executeOperation，核验 Pool、initiator、资产、金额和 premium，回调内归还本金加费的精确授权。实读 FLASHLOAN_PREMIUM_TOTAL=5 bp，新版源码按向上取整，60 USDC 对应 0.03 USDC，按部署版本和模拟复核。若将来有官方 receiver，开仓需在回调中卖 F、供抵押给 U、凭精确委托借 F+费，再由 Pool 拉回。减仓需先代还、拉 aToken、赎回卖币覆盖 F+费，回调外清账。代还全退还要求链上零债断言。未找到能用该入口完成此套通用循环的已核验官方 receiver，禁用。迁移器只有还、取，GA1 没有 Pool 的供、借，故未把免费闪贷开仓列为已支持。

按整个 Pool 的 getUserAccountData、所有 enabled reserves、oracle 和 eMode 重算 HF 与 LTV，Pool 只执行自身健康检查。首次限制到无其他抵押或债务、无 stable debt、非隔离、非 silo、eMode=0。拒绝未知修订、流动性不足、超 caps、失效 oracle、暂停及不允许的冻结方向。高负债取不出 X 时只展示可模拟成功的闪贷部分去杠杆。延迟入块后额外存款可能被 MAX 一并取回，必须提示“执行时全部”，不可增加卖量。

## 2. SparkLend

**官方绑定。** [SparkLend 注册表](https://github.com/sparkdotfi/spark-address-registry/blob/master/src/SparkLend.sol) Provider `0x02C3eA4e34C0cBd694D2adFa2c690EECbC1793eE`，同区块 getPool、getPoolDataProvider、getPriceOracle 分别为 `0xC13e21B648A5Ee794902342038FF3aDAB66BE987`、`0xFc21d6d146E6086B8359705C8b28512a983db0cb`、`0x8105f69D9C41644c6A0803fDA7D03Aa70996cFD9`。Pool.getReserveData 的 spWETH `0x59cD1C87501baa753d0B5B5Ab5D8416A45cD71DB`、USDC 可变债务 `0x7B70D04099CB9cfb1Db7B6820baDAfB4C5C70A67`，spWETH.getIncentivesController() 为 `0x4370D3b6C9588E02ce9D22e684387859c7Ff5b34`。代币与 Uni V3 见公用表。

1. 开仓。U 向 Spark Pool 精确授权 S 并 supply WETH，借 B USDC 到 U，Uni V3 500 exactInput(B,M) 到 U，再精确授权 M 并 supply。另跑 `spark-credit`，把借款替换成上一节的三次委托调用，使用 **Spark** 的债务代币和 Pool，额度 B，同批归零。
2. 部分。U 调 Spark.withdraw(C,X,U)，精确卖 X，设最小输出，Spark.repay(D,R,2,U)，清剩余 D 授权。所有返现直接到 U。
3. 全退。取 X、换币覆盖 K、精确授权 K、Spark.repay(D,MAX,2,U)、清零、Spark.withdraw(C,MAX,U)。两种 scaled 余额验证为零。无外部持有 spWETH，不需 permit。若另有已核验的 Spark 取款器才能讨论精确 spWETH permit 或 approve，约束与上一节相同，不给 Aave 迁移器任何 Spark 权限。

**边界。** [Spark 闪贷逻辑](https://github.com/sparkdotfi/sparklend-v1-core/blob/master/contracts/protocol/libraries/logic/FlashLoanLogic.sol) 使用 percentMul，实测费率参数为 **0 bp**，不得写死或借用 Core 的费率。仍需检查 reserve 的 flash 开关、资金量、独立 receiver 和回调时真实 premium，未验证 receiver，不启用。Morpho 闪贷也不能改变迁移器 immutable Pool。分叉核验 Core 迁移器的 AAVE_V3_POOL() 指向 Aave。HF/LTV 和中间取款用 Spark 自身价格与全池配置，使用其修订的指数舍入。沿用上节的市场限制，排除 Spark Savings、原生资产及多债务账户。主要失败模式是混用合约或精度、冻结、份额变动和先取失败。按 provider 固定部署，逐步模拟，审批、路由残余和委托逐项回读。

## 3. Lista Moolah

**仅验证 BNB Chain 56 浮息直连市场。** [BSC Core](https://docs.bsc.lista.org/for-developer/lista-lending/smart-contract/smart-contract-bsc-core) Moolah `0x8F73b65B4caAf64FBA2aF91cC5D4a2A1318E5D8C`。[官方目录](https://api.lista.org/api/moolah/allMarkets) 的市场 `0x88fc67f80bc90b7f089d186d8fcf2aa05b100f4268c02a5cf0d88e64602f7702` 实读 idToMarketParams 如下。

- D USD1 `0x8d0D000Ee44948FC98c9B98A4FA4921476f08B0d`，C BTCB `0x7130d2A12B9BCbFAe4f2634d864A1Ee1Ce3Ead9c`，oracle `0xf3afD82A4071f272F403dC176916141f44E6c750`，IRM `0xFe7dAe87Ebb11a7BEB9F534BB23267992d9cDe7c`，LLTV 86%。两币 provider 和 broker 均为零。
- [PancakeSwap V3 部署表](https://developer.pancakeswap.finance/contracts/v3/addresses) 的 SmartRouter `0x13f4EA83D0bd40E75C8222255bc855a974568Dd4`、QuoterV2 `0xB048Bbc1Ee6b733FFfCFb9e9CeF7375518e25997`、Factory `0x0BFbCF9fa4f9C56B0F40a671Ad40E0805A091865`。使用[官方代币表](https://tokens.pancakeswap.finance/pancakeswap-extended.json) 的 USDT `0x55d398326f99059fF775485246999027B3197955` 和 WBNB `0xbb4CdB9CBd36B01bD1cBaEBF2De08d9173bc095c`。Factory.getPool 对应 USD1/USDT 100 `0x9c4ee895e4f6ce07ada631c508d1306db7502cce`、USDT/BTCB 500 `0x46cf1cf8c69595804ba91dfdd8d6b960c9b0a7c4`、仅备资 WBNB/USDT 500 `0x36696169c63e42cd08ce11f5deebbcebae652050`。
- **更正阶段计划的部署假设。** 公用表所引 Morpho SDK 的 56 已列 Bundler3 `0x16D40b9DF1497468195BFAfeb2718e486E15bF91` 和 GA1 `0x87c93660ECe6E68C6492EabBbBdbaafA102ae3a3`。实读 GA1.BUNDLER3() 一致，MORPHO() 为 `0x01b0Bd309AA75547f7a37Ad7B1219A898E67a83a`，与 Moolah 不同，SDK 此链未列 ParaswapAdapter。不能直接复用 GA1 的 MAX shares 查询。

**最小路径。** p 为完整链上参数，callback data 为空。每次 supply、repay 和 exactInput 在 U 内包精确授权与归零，不调用 setAuthorization。

1. 开仓。`supplyCollateral(p,S,U,0x) → borrow(p,B,0,U,U)`，Router.exactInput(USD1 → USDT → BTCB,U,B,M)，`supplyCollateral(p,M,U,0x)`。额外 BTCB 留 U。
2. 部分。`withdrawCollateral(p,X,U,U)`，反向 exactInput 固定 X、下限覆盖 R，`repay(p,R,0,U,0x)`。剩余 D 在 U，Router 的三币余额和钱包 allowance 回到零。原型 SmartRouter 内层无 deadline，产品须用已验证的带截止时间外层调用或禁用过期风险不可接受的路径。
3. **被否决的全退**。锁定确认的抵押 A 和 borrowShares H，先取 X 换币，精确授权 K，`repay(p,0,H,U,0x)`，最后 `withdrawCollateral(p,A-X,U,U)`。普通样本成功清零。对完全相同的 calldata，在独立快照预先增借 16 USD1，最后一取因抵押不足回退。若同时增加 0.001 BTCB，最后一取仍健康，**交易成功，剩余 15988415687175397774436039 份债务、16000000006185189233 单位 USD1 和 1000000000000000 单位 BTCB**。测试模拟的是签名后状态变化的效果，用预先构造的 calldata 在变更后发交易，没有声称同一 EOA 的相同 nonce 被执行两次。仅签名前复读、minLoan 或健康检查都堵不住。禁止把该流程标记为 Max。只有找到官方在执行时读全部份额且受 K 约束的还款器，或可在同批断言末态 borrowShares=0 的官方执行器后才能重开。期间保留二阶段独立还款入口。

**闪贷和专用权限。** [Moolah](https://github.com/lista-dao/moolah/blob/master/src/moolah/Moolah.sol) 的 `flashLoan(D,F,data)` 在未暂停、代币未被禁止且现金充足时先转 F、调用 msg.sender.onMoolahFlashLoan、再拉 F，无显式 premium，本市场 D 未列黑名单。需要官方接收器在回调中换币、存借或还取，给 Moolah 精确 F 并清残余。[PositionManager](https://github.com/lista-dao/moolah/blob/master/src/utils/PositionManager.sol) 是浮息迁往定期的专用回调，不能充当通用接收器。无合适接收器时不尝试 GA1 伪兼容。

[Provider](https://github.com/lista-dao/moolah/blob/master/src/provider/SlisBNBProvider.sol) 控制抵押时必须经其供取，ERC-20 需 U 给指定 provider 精确额度，再核验 provider → Moolah 的消费、LP 同步、唯一收款人和双边 sweep。原生包装、LP 权益与授权未覆盖，首发拒绝任一非零 provider。broker 要求由 broker 借收及还款，含期限和独立利息，同样禁用。每签核对 pause、白名单、黑名单、broker、provider、供借上限和预言机有效期。取 `getPrice(p)` 的 1e36 原始价格，抵押折 D 后乘 LLTV，除以向上取整的债务得 HF。借款份额向上、按资产还款份额向下、全还资产向上，非零余债按向下取整检查 minLoan，本块为 15012366136357501764。不能套用 Blue 的 IRM。BNB 预言机可能随时间失效，失败即停。

## 4. Fluid T1

**官方地址。** [Fluid 部署表](https://github.com/Instadapp/fluid-contracts-public/blob/main/deployments/deployments.md) 的 VaultResolver `0x6943Ed9E53e3713Bf24a92016984254311772F1A`，getVaultAddress(14) 为 `0x1982cc7b1570c2503282d0a0b41f69b3b28fdcc3`。getVaultEntireData 得到 Factory `0x324c5Dc1fC42c7a4D43d92df1eBA58a54d13Bf2d`、Liquidity `0x52Aa899454998Be5b000Ad077a46Bbe360F4e497`、oracle `0xfd11fB5207D586f8B39b9855beb46cbF8d016d0d`，wstETH / USDC，CF 82%、LT 88%、gap 5%、借款费率 0。代币和两跳池见公用表。

1. 开仓。新用户先精确批准 S 并 `operate(0,+S,0,U)`，清零、从回执和 resolver 取得 n，并核实 owner。**这是独立的一笔有资金交易**，若后续取消保留无债 NFT，可用原取款入口。不能预测下一 NFT ID。已有该 NFT 则从此开始一笔加杠杆，`operate(n,0,+B,U)`，卖 B USDC 经 Uni V3 500 → WETH → 100 → wstETH，精确批准 M 后 `operate(n,+M,0,U)`，超额返 U。
2. 部分。`operate(n,-X,0,U)`，反向两跳卖 X，最小输出 ≥ R，精确批准 R，`operate(n,0,-R,U)`。
3. 全退。仍只卖固定 X，最小输出 ≥ K，批准 K 后 `operate(n,INT_MIN,INT_MIN,U)`，按实时 tick 和指数结清两边，清零 D 授权。INT_MIN = −2²⁵⁵，不能把 resolver 报出的债务直接取负代替。LogOperate 和实际转账确认实扣。#20591 的 NFT 仍属 U，余额和债务均为零，原始槽仍有元数据。

**权限、闪贷及残余。** [T1 operate](https://github.com/Instadapp/fluid-contracts-public/blob/404d73f91e6806f881f8dabeb30494f93f9e99b7/contracts/protocols/vault/vaultT1/coreModule/main.sol) 在取款或增债时要求 ownerOf(n)==msg.sender。ERC721 approve 并不能让普通 bundler 代表 owner 操作。不转让 NFT，不设 operator，底层只精确批准 vault 和 router，操作间清零，U 接收全部残余。不能假定一次 operate 允许用尚未收到的借款支付本次抵押。[Fluid DEX](https://github.com/Instadapp/fluid-contracts-public/blob/main/contracts/protocols/dex/poolT1/coreModule/core/main.sol) 有 swapIn、swapOut 及 callback 版本，前者可在独立验证池和限价后作为替代。回调需要真实付款接收器。[T1 Migrator](https://github.com/Instadapp/fluid-contracts-public/blob/main/contracts/periphery/migration/SPEC.md) 使用 Instadapp 闪贷聚合器搬迁 NFT，未证明可作用于原 NFT 的通用杠杆，不采用。

**风险边界。** 每腿核对 vaultByNftId、owner、原始 position、tick、清算状态、gap 后可取、caps 后可借、最低借款和 Liquidity 各方向最小值，显式指数优先，规避错误 11024。按[第二阶段取整验证](MULTI_PROTOCOL_2B_FORK.md)对新旧版本取保守值，每次 operate 后再投影下一腿。独立读取 oracle.getExchangeRateLiquidate 与 resolver 比对，HF(WAD)=floor(C余额 × 清算价 × LT基点 / (D余额 × 10¹³))，可操作性用 operate 价和 CF。手续费金额和费率涨任一项均须重新确认。operate 无用户 fee 上限，入块前治理变更无法硬拦，要求硬保证时禁止增债。禁用 T2–T4、智能抵押或债务、原生币、清算中及先取不足的仓位。

## 5. Euler v2

**来源与授权。** [Ethereum 官方部署表](https://github.com/euler-xyz/euler-interfaces/tree/5f9bacae91f395efeb77ef448b6d21226ef85ad0/addresses/1) 的 CoreAddresses、PeripheryAddresses、LensAddresses 给出 EVC `0x0C9a3dd6b8F28529d72d7f9cE918D493519EE383`、Factory `0x29a56a1b8214D9Cf7c5561811750D5cBDb45CC8e`、Swapper `0x719F8b330CcA71cb6195D032A43194C7D3F9Fb45`、SwapVerifier V `0xB1C777BE7965dCdE810645497CC1e6e5997BD6C5`、AccountLens `0x2C5C13e4600AAbf77c1FdaA7b63d2D654DdFf7C5`。[EVK 目录](https://v3.euler.finance/v3/evk/vaults?chainId=1) 取抵押库 CV `0xD8b27CF359b7D15710a5BE299AF6e7Bf904984C2` 和债务库 DV `0x797dd80692c3b2dadabce8e30c07fde5307d48a9`。两者 isProxy=true，EVC 一致，asset() 为 WETH、USDC，DV.dToken() 为 `0x071D61491b9f03A1905915E4b3935821Dac4667b`。[Uniswap V2 Factory](https://docs.uniswap.org/contracts/v2/reference/smart-contracts/factory) `0x5C69bEe701ef814a2B6a3EDD4B1652CB9cc5aA6f` 的 getPair(USDC,WETH) 为 P `0xB4e16d0168e52d35CaCD2c6185b44281Ec28C9Dc`。

普通 EOA U 直接调用 [EVC.batch](https://github.com/euler-xyz/ethereum-vault-connector/blob/master/src/EthereumVaultConnector.sol)，子账户 A=U XOR 1。验证 prefix owner、lockdown、相关参与者的 operator、controller 和抵押集，首发限定独占子账户、单 DV、无既有 DV 存款。**从不设置 operator**。EVC 自调用 item 的 onBehalfOfAccount=0，借款和支取用 A，入金用 U。只需 U 预先给 CV 精确 S，失败时独立撤销。下列每步交易均在一个 batch 内。延迟流动性检查使得借款可排在首次入金前。

1. 开仓。EVC.enableCollateral(A,CV)、enableController(A,DV)，`DV.borrow(B,P)`，P.swap(0,Q,V,0x)，V.verifyAmountMinAndDeposit(CV,A,Q,deadline)，`CV.deposit(S,A)`，V.verifyDebtMax(DV,A,债务上限,deadline)。V 仅按收到的余额 forceApprove CV，存完清零。样本上限 B+1 是最小单位取整保护，实际 Borrow=B，产品应按部署版本计算而非固定加一。
2. 部分。A 执行 `CV.withdraw(X,P,A)`，P.swap(Q,0,DV,0x)，V.verifyAmountMinAndSkim(DV,A,Q,deadline) 检查 DV 的实际余额减 cash，再 skim 到 A。A 执行 `DV.repayWithShares(R,A)`，`DV.redeem(MAX,U,A)` 取回本次未用份额，V.verifyDebtMax(DV,A,旧债含合理利息上限−R,deadline)。无 D 授权。repayWithShares 在别人提前代还时可能封顶。首发建议用户指定卖量 X，将 R 标成还款上限并展示实扣，不开放无法保证精确 R 的模式。
3. 全退。前半同上，[repayWithShares](https://github.com/euler-xyz/euler-vault-kit/blob/master/src/EVault/modules/Borrowing.sol) 传入明确 K，在库内封顶实债，赎回剩余 DV 份额。**verifyDebtMax(DV,A,0,deadline)**，再 `DV.disableController()`（非零债务会失败），`CV.redeem(MAX,U,A)`，EVC.disableCollateral(A,CV)。若有未清债、现金不足、余份额太小无法赎回或 vault 检查失败，整批回退。原型以 K 限制清偿本金，未在 calldata 单独扣除转换成本。实现时应把转换损耗计入总预算，在 K 内扣除经证明的最坏舍入上界后传参，卖量必须覆盖转换损耗。无法界定时禁用。

**成交与限制。** 直连 P 先验证 token0、储备与余额。给定输入 x 和储备 rIn、rOut，固定 Q=floor(997x·rOut/(1000rIn+997x))，直接向 P 发送 x 后同批请求 Q，池 invariant 不满足即回退。无 router 授权，价格改善时按约定 Q 支付，不自动追加收益。V2 费率和深度可能显著劣于 V3，需比较净成本及价格冲击，拒绝差价过大或无直接交易对的路线。V 的下限是资产，不能代替 minted shares 下限。DV 的 skim 会包含已有超额，签前拒绝非零 `balance−cash` 和非空 V。MAX 赎回会包含同一子账户新增存款，禁止混用旧存款。退出后 A、V、Swapper、EVC、router 两种底层均为零，A 的两库份额和 controller 均为空。

签前 `batchSimulation` 追加 AccountLens，核验所有 item、accountStatus 和 vaultStatus，实际 batch 末尾由 EVC 对受影响账户和库执行延迟检查。HF 取清算抵押值 / 清算负债，原型用 DV.accountLiquidity(A,true) 交叉取值。LTV 按预言机未折扣价值计算，不能把借款 LTV 折算值当作资产。用户阈值另行比较。禁用非 EVK 代理、非预期 hook、抵押未接受、锁定、前缀异常、多 controller、部分赎回不足和不支持 skim 的配置。

**第二条已实测路线。** 把 P 换成 [Swapper](https://github.com/euler-xyz/evk-periphery/blob/main/src/Swaps/Swapper.sol)，`swap(Generic,mode=0,...,abi.encode(SwapRouter,exactInput))`。开仓输出进 V，继续 [verifyAmountMinAndDeposit](https://github.com/euler-xyz/evk-periphery/blob/main/src/Swaps/SwapVerifier.sol)。减仓输出进 Swapper，`repay(D,DV,R 或 MAX,A)`，sweep 输入和剩余 D 到 U，verifyDebtMax 及退出检查同上。Generic 自身不能验证路由，须逐字段验证内层命令和 receiver。专用 UniswapV3Handler 不支持 mode=0。该变体成本较低，但 [BaseHandler](https://github.com/euler-xyz/evk-periphery/blob/main/src/Swaps/handlers/BaseHandler.sol) 会重新设 max，Swapper → Router、DV 的大额授权在操作后依然存在。MAX 还款还可能消耗超过 K 的换出款。即使没有用户授权或资产残余，也**不按现有 GA1 例外放行**。上线优先直连方案。

## 原型证据及复现

[脚本](../scripts/stage3-poc/) 使用仓库 viem 和 Anvil 1.4.4，固定来自第二阶段的 Ethereum 26717329、BNB 141676570，秒级推进分叉时间。各起一个干净节点，再从仓库根运行第三条命令。公共 RPC 历史状态可用性会变化，可替换为同链 archive。公共节点只读，脚本只向固定 loopback 地址发本地交易，检查 hardfork、chainId、存在 fork block 且链头尚未推进，随机新账户，不读取钱包密钥。备资只增加本地原生余额，以包装、Lido 和 DEX 获得初始资产。无合约部署、代码或协议存储替换、预言机覆盖、持币者冒用。每条路径使用独立快照，反例分支也会回滚。

```sh
anvil --host 127.0.0.1 --port 19933 --hardfork osaka --fork-block-number 26717329 --fork-url https://eth-mainnet.public.blastapi.io --no-rate-limit --silent
anvil --host 127.0.0.1 --port 19932 --hardfork osaka --fork-block-number 141676570 --fork-url https://bsc-mainnet.public.blastapi.io --no-rate-limit --silent
bash scripts/stage3-poc/run.sh
```

离线复核已提交的事件、金额、残余和反例可运行 `node scripts/stage3-poc/check.mjs`。单跑示例为 `node scripts/stage3-poc/wallet.mjs flash` 和 `node scripts/stage3-poc/euler.mjs euler`。脚本把新记录放到临时目录，仓库[八份 JSONL](../scripts/stage3-poc/records/) 为本轮证据，含 **70 笔本地回执，56 笔成功（含 Lista 反例和准备），14 笔预期回退**。换用不同上游后均按相同区块哈希核对。预构建的旧交易在前置变更后复用原 calldata，快照分支会重用块高。哈希仅供本地记录对照。

表内抵押与债务均为原始最小单位，顺序为 C / D，HF 截至小数点后三位。初始 U 持有 0.4 WETH（两池）、0.2 WETH（Euler）、0.319218953586099861 wstETH（Fluid 建 NFT 前）或 0.018897183160833972 BTCB，D 为零。S 分别为 0.2 WETH、0.2 wstETH、0.005 BTCB。以太坊借 60 USDC、部分还 15 USDC，BNB 借 80 USD1、部分还 20 USD1。**以下正常退出后仓位两边均为零**，钱包余额包含未投入部分和卖币找零。

| 记录 | 开仓后 C / D · HF | 部分后 C / D · HF | 全退 Repay 或实际扣款 D | 最终钱包 C / D |
|---|---|---|---:|---|
| [Aave](../scripts/stage3-poc/records/aave.jsonl) | 238128530040577213 / 60000001 · 5.224 | 228118790030656353 / 45000002 · 6.673 | 45000003 | 398063352572133356 / 2984213 |
| [Spark](../scripts/stage3-poc/records/spark.jsonl) | 238128530040577215 / 60000000 · 5.350 | 228118790026372615 / 45000001 · 6.834 | 45000001 | 398063353226958283 / 2984214 |
| [Lista](../scripts/stage3-poc/records/lista.jsonl) | 6623145221575928 / 80000000000000000001 · 3.505 | 6197026989088999 / 60000000030925947920 · 4.372 | 60000000077314837304 | 18814739427860390 / 3962143492095964422 |
| [Fluid](../scripts/stage3-poc/records/fluid.jsonl) | 230448332978634284 / 60000004 · 6.634 | 222454846226335042 / 45000010 · 8.539 | 45000015 | 317672398900713565 / 2971614 |
| [Euler](../scripts/stage3-poc/records/euler.jsonl) | 238053427809400952 / 60000000 · 5.349 | 228064403131247076 / 45000001 · 6.833 | 45000002 | 198067361224423501 / 2669509 |
| [Euler Swapper](../scripts/stage3-poc/records/swapper.jsonl) | 238132343274904704 / 60000000 · 5.351 | 228122603287096434 / 45000001 · 6.835 | 45000002 | 198063353303938058 / 2984213 |

- [Aave 委托 + 闪贷 + Velora](../scripts/stage3-poc/records/flash.jsonl) 和 [Spark 委托](../scripts/stage3-poc/records/spark-credit.jsonl) 的余额与各自直借一致。核对 BorrowAllowanceDelegated、Supply、Borrow、Withdraw、Repay，另有 Morpho FlashLoan。无需向 Bundler3 授权。Lista 核对 SupplyCollateral、Borrow、WithdrawCollateral、Repay 的资产与份额，Fluid 每批两次 LogOperate。Euler 按 Deposit、Withdraw、Borrow、Repay 和份额余额核对。直连 Euler 部分还款事件 15000000，实际成本 15000001。全退事件 45000002，实际成本 45000004。差异为份额转换损耗，进入净输出及总成本比较。
- 反例包括两个 Pool 的四组、Fluid 一组，各有旧请求前新增 1 USDC 和授权仅给一半两种失败，均因 transferFrom 额度不足回退。回退后钱包余额及 scaled 份额或 Fluid 原始仓位未变。Lista 两笔失败及一笔不安全成功见专节。Euler 两条路线分别在取出后跳过还款，verifyDebtMax(0) 回退，选择器 `0x1c27d2c0`，仓位份额未变。没有用事后重置代替合约回退。回退块仍会计息。
- 记录中 events 按日志顺序列发出者、名称和 ABI 参数（viem 输出 indexed 参数在前，其余参数在后），未解码项保留 topics 与 data。普通钱包的 grants 顺序为 C→协议、C→路由、D→协议、D→路由，transit 为路由 C、D、桥接币。委托变体另记 credits、aToken→GA1、迁移器 D→Pool、adapter C→Augustus 以及 Bundler3、GA1、迁移器、V、adapter 各自的 C/D/aToken。Euler 的 transit 按 A、V、Swapper、EVC、Router 各 C/D，grants 为 U 的 C→CV、D→DV 和 V 的 C→CV，shared 为 Swapper 的 C/D→Router、D→DV。前述临时额度和中转余额均为零，shared 的含义见 Euler 专节。失败轨迹的 USDC 实现 `0x43506849d7c04f9138d1a2050bbf3a0c054402dd` 来自 USDC 的 keccak256(org.zeppelinos.proxy.implementation) 槽，Moolah 和 USD1 的 `0x9321587ea0dc8247f8f03e8696c047b2713bb79a`、`0x694aa534bdef8ed63244eb902e7914e527891f08` 来自各自 EIP-1967 implementation 槽。
- 原型仅执行固定样本，卖量按开仓报价比例留 5% 余量并复查反向 minOut，未把 5% 当滑点或费用。产品须由反向报价求满足下限的最小 X 并展示，避免多卖。原型以真实回执验证资金路径，没有实现钱包交互、完整签名前守卫、全市场枚举或持续监控。未测试其他链、Pool 自身闪贷、Fluid DEX 回调、Moolah 专用回调和独立 permit。

## 决定

1. 接受钱包覆盖范围。除 Euler 外，新增协议首版仅支持已具备 EIP-5792 原子批处理能力的钱包和单轮低倍杠杆。按账户和链读取 `wallet_getCapabilities`，只接受 `atomic.status=supported`，发送须用 `wallet_sendCalls` 并要求 `atomicRequired`。不代开 EIP-7702 等账户代码委托，不接受需要升级的 ready，不允许顺序发送代替原子性。普通 EOA 隐藏这些路由，说明原因，保留第二阶段功能。既有 Morpho 路径保持不变。
2. 接受链上保护边界。自定义 HF/LTV、份额价格和 Fluid 费率沿用第二阶段的严格签前检查和确认页披露。全额退出必须由链上零债断言或等价机制保证全部清偿或整笔回退。
3. Euler 只走核验过的直连交易对和 SwapVerifier。价格不佳、报价缺失时停止。禁用官方 Swapper 分支，不扩大授权例外，不设置长期 operator。
4. 暂缓 Lista 全组杠杆，界面显示 “Leverage not supported yet” 并解释官方路径尚不能在执行时强制清偿全部债务。找到并验证该路径后再开放。

实现顺序为公共模型 → Euler（A 批）→ Aave → SparkLend → Fluid T1。每个方向验证报价期间和签名前仓位变化、旧债缓冲、费用和滑点边界、低 HF 确认、撤销、历史余额及回退哈希。保留 Morpho 三路线及公共回归。

## A 批实现与验收

### 公共模型

[执行入口](../app/lib/leverage/executor.ts)按协议分派。Morpho 沿用 SDK action、授权签名顺序和仓位守卫，报价和重建均检查净成本。Euler 的[确认模型](../app/lib/leverage/execution.ts)将每次重建的固定字段、编码后调用、旧债、费用、各腿份额和最差结果与点击确认时的计划比较，不在批准后滚动基准。开仓只允许钱包给 CV 精确额度，替换非零值须先归零。重用精确额度而后拒签也提供撤销入口。回执核验失败时保留哈希并继续清理。

钱包能力只认可 [EIP-5792](https://eips.ethereum.org/EIPS/eip-5792) 的 supported。公共代码提供原子请求编码、ERC-20 与信用委托权限的读回和批内清零。A 批不发送其他新协议的批次，接入各协议时仍须验证完整模拟和钱包批次状态、回执。普通 EOA 可执行 Euler 和原有 Morpho 交易。

### Euler 选择与保护

- 唯一入口为 Ethereum eWETH-2 / eUSDC-2，使用独占 XOR 子账户 1–255。开仓要求空仓，减仓要求单抵押、单 controller、无 DV 存款。Factory 返回的两库实现均须为 `0x8Ff1C814719096b61aBf00Bb46EAd0c9A529Dd7D`，核验代理元数据、零 hook、EVC、资产、USD 计价单位、交易对和参与者权限。升级后须重新核验。
- 直连价格采用两个首版上限。V2 价格冲击最多 50 bp，扣除费用和舍入损耗后的净得相对 Euler oracle 最多折价 100 bp。交易的卖量和输出都锁定，滑点为 0，报价改善不追加收益，变差不能满足原输出时重新报价或链上回退。有效期 1–30 分钟。同一轮定价和模拟跨块则停止。禁用 Swapper。部分去杠杆同时指定卖量和还款上限，最差 LTV 须降低。用户自定义阈值和份额价格只在签前检查。
- 空仓借款直接以本金为上限。对旧债用 debtOfExact 和 interestAccumulator 比较未转为 USDC 整数前的取整区间，另限计息 10 bp。按照 [EVK repayWithShares](https://github.com/euler-xyz/euler-vault-kit/blob/master/src/EVault/modules/Borrowing.sol) 的封顶和向上取整，准入要求每个 DV 最小份额对应的资产小于两个最小单位。skim 向下与还款向上各损失不足一个份额，剩余赎回向下取整，整数损失上界取 4 个 USDC 最小单位。全退固定输出为 K，卖量用 V2 公式反解向上取整，偿还上限为 K−4。即使入块时转换率漂移，总卖出所得仍锁定为 K，未清债就由 [SwapVerifier](https://github.com/euler-xyz/evk-periphery/blob/main/src/Swaps/SwapVerifier.sol) 的 verifyDebtMax(0) 回退，随后关闭 controller、赎回全部抵押并取消抵押。预算太小或模拟无法赎回余份额则不报价。
- eth_simulateV1 可用时模拟准备与 EVC 批次。方法缺失时先用份额预览和 oracle 投影，授权后必须经过完整 batchSimulation、AccountLens 和实际 batch 模拟。中转账户历史余额或 DV 超额非零时拒绝。签后额外转入由回执单列，不能抵扣固定交易对输出。仅钱包接收赎回和找零。EVC 自身的偿付检查、固定输出、截止时间、债务上限在链上执行。

### A 批验收修订

**成交核验。** [准入和成交检查](../app/lib/leverage/euler/state.ts)分别判断仓位。开仓只接受空仓。部分去杠杆成交后，允许单一 CV 抵押和 DV controller 继续存在，即使实债已被清零。[回执](../app/lib/leverage/euler/receipt.ts)逐项核对实际还款、销毁份额、赎回份额和钱包转账。若用户提前还清，[EVK](https://github.com/euler-xyz/euler-vault-kit/blob/master/src/EVault/modules/Borrowing.sol#L87-L115) 不烧份额也不发 Repay，此时须零债且全部 DV 存入份额已赎回。此后选择 Full exit 只执行验零债、关闭 controller、赎回全部 WETH 和禁用抵押。两种全退都要求债务、两库份额、controller、抵押列表清空。

**净折价和最小金额。** [定价](../app/lib/leverage/euler/plan.ts)以整数交叉相乘比较，净得价值低于投入价值的 99% 即停止，显示的 bp 向上取整。开仓按新增可赎回 WETH 扣除钱包输入计价。减仓和全退以实际还款加钱包找零为净得，投入取卖量与实际减少的可赎回 WETH 的较大者。另按池输出减 4 个 USDC 最小单位校验最坏成本。池输出的不足一单位部分、抵押份额转换和债务库舍入一起检查。复用第二阶段舍入规则，损失达到 0.1% 警告，达到 1% 禁止。固定输出不超过 400 个最小单位的卖出不能覆盖最坏舍入风险。签前每次重建都重新计算，出现新警告须重新预览。

[Morpho 三条路线](../app/lib/leverage/morphoCost.ts)均按市场 oracle 的 10³⁶ 比例计算抵押变化的价值，对比实债变化和钱包净收支，适用相同 100 bp 限额。ERC-4626 核对存入后可赎回值、赎回前铸造成本、循环各腿和份额闪贷，LitePSM 另核对扣费后换算和各腿整数舍入。Velora 直接转移抵押代币，按 calldata 最低输出和实际债务变化估值，检查最低输出取整。签后价格或份额变化仍受各协议原有链上限制约束。HF 显示向下取整，LTV 向上取整，接近清算、警告或用户自定义门槛时增加小数位。

**外部 operator。** 每次报价及签前复核都扫描 [EVC OperatorStatus](https://github.com/euler-xyz/ethereum-vault-connector/blob/master/src/Events.sol#L33-L37)。按 EVC 地址和钱包前 19 字节过滤，从同一报价区块向前查连续区间。首段 64 块，之后逐次扩大四倍。根据 [EVC 的前缀所有权注册机制](https://github.com/euler-xyz/ethereum-vault-connector/blob/master/src/EthereumVaultConnector.sol)，授权前必须注册且所有权不可移除，故仅在前一个区块尚未注册时提前结束。历史状态不可读时须补查到创世块。按地址去重后用 [isAccountOperatorAuthorized](https://github.com/euler-xyz/ethereum-vault-connector/blob/master/src/interfaces/IEthereumVaultConnector.sol#L117-L130) 在报价块逐一查当前子账户。任一有效授权都阻止操作，界面提供按地址独立签署的 setAccountOperator(account, operator, false)，仅撤销该子账户的权限，成交后读回。无法完整扫描或确认时明确提示并阻止签名，因为用户勾选确认无法证明子账户独占。依赖 RPC 如实返回日志，签后新增的权限无法由该扫描防止。

**退出可行性。** 开仓前按成交后的两侧储备反算全退卖量，并复查价格冲击、净折价、抵押和现金。10 bp 预算至少须容纳 4 个舍入单位和 1 个跨块利息单位，故最小借款为 0.005 USDC。0.004 USDC 在同块能通过模拟，下一块的债务向上取整已足以让全退回退。检查基于当前参数，未来流动性和价格仍可能变化。若部分还款预计剩余债务过小，会提前警告。已有极小仓位可按页面链接进入 Ethereum eUSDC-2，选择原来的子账户和 eWETH-2，使用钱包 USDC 依次执行 Repay → Max 和 Remove collateral → Max。该基础路径关闭 controller 并取回抵押，可能保留空的抵押列表项。

### 修订后分叉复测

- 以 757fe7b 的验收流程复测本地 Osaka 分叉。Ethereum 26717329 预签卖 0.011 WETH、上限 14 USDC，先还 52 USDC，页面确认实际还款 10.000002 USDC、钱包返现 7.239889 USDC，随后无兑换全退。另测提前清偿全部债务，回执显示还款 0。25、50、100 个最小单位的微额报价均停止。0.005 USDC 跨块开仓全退成功，已有极小仓位用基础入口清债并取回抵押。
- 复核不同子账户、任意外部 operator、签前新增、撤销读回、日志不可用、权限残留、报价和模拟期间变化、纯计息、签后增债缓冲内外，以及 HF 和 LTV 边界。HF 1.049999791676799731 显示为 1.049999。大幅改善开仓成交价但使反向退出折价超限的场景也被阻止。
- Ethereum 26716021 三条 Morpho 路由各开仓、部分和全退，最终债务与抵押均为零。专项核对 161 条回执，含 5 条预期回退，独立复算 19 个还款价格上限一致。第二阶段六协议基础市场抽样共 60 条成功回执，另测金库。Dashboard 26 组中 19 组与旧文本一致，7 组仅 HF 从 0.999 增加到 0.999997，复算 WAD 为 999997589727663022。沿用原 Morpho 正文、行和告警范围。

### 初版实测（757fe7b）

[模拟钱包脚本](../scripts/stage3-a/euler.fork.test.ts)直接调用产品计划和签前守卫。[原始 JSONL](../scripts/stage3-a/euler.jsonl)记录钱包、子账户、区块哈希、交易哈希、事件及每步仓位。logs 每项依次为发出地址、topics 和 data。transit 为子账户、SwapVerifier、EVC 各自的 WETH 和 USDC。approval 和 temporary 分别是用户和 SwapVerifier 给 CV 的 WETH 额度。每个正常步骤后两项额度、中转、DV 份额及超额均为 0，相关 operator 均为 false。

| 动作 | CV 份额（原始） | 债务 USDC | 钱包 WETH | 钱包 USDC |
|---|---:|---:|---:|---:|
| 包装后 | 0 | 0 | 0.2 | 0 |
| 开仓 | 227283836038892473 | 60 | 0 | 0 |
| 卖 0.01 WETH | 217736238341430801 | 45.000001 | 0 | 0.672926 |
| 全退 | 0 | 0 | 0.199312572330821913 | 0.717923 |

Borrow 60，部分 Repay 15，含转换成本 15.000002。全退卖 0.028740855717094584 WETH，预算 45.045001 USDC，Repay 45.000002，含转换成本 45.000004。两库份额、抵押列表和 controller 均清空。另用注入钱包在工作台实跑低 HF 勾选和三个正常动作，独立分叉的时间推进略有不同。

- 签前增加 1 个最小单位的本金、最后一次模拟期间增借均停止。只推进 12 秒的计息分支通过。开仓借 1490 USDC 时 HF 1.036051904047987453，须单独确认。把最小 HF 提高 1 或最大 LTV 降低 1 个 WAD 精度单位均被拒绝。另验证 1 wei 历史余额、缺少 eth_simulateV1 时准备后的完整模拟及撤销。
- 先真实签署 nonce n+1 的退出，再用 n 借款，随后广播已签名交易。独立快照中同一已签退出哈希在增借 0.000001 USDC 时成功清零，在增借 1 USDC 时整批回退，零日志，份额、权限与钱包余额不变。快照重用块高和哈希。计息仍可推进。
- [回归索引](../scripts/stage3-a/regression.tsv)中 actionEnd 两列为整个动作结束后的份额和抵押。Ethereum 26716021 上 ERC-4626、LitePSM、Velora 各跑开仓、部分和全退，12 笔回执成功。LitePSM 退出沿用 Velora。三组最终债务和抵押均为 0，用户对 GA1 的额度、Morpho 授权及适配器残余归零。另抽样 Blue 供取借还。26716965 上 Aave Core、SparkLend 各 11 笔。26717329 上 Fluid T1、Euler 基础交易、Lista 分别 11、9、12 笔。基础交易回归沿用本地分叉备资及历史目录。Dashboard 复用历史快照，26/26 样本的 Morpho 正文、行和告警一致，未比较独立的其他协议及 Merkl 区域。

复现时先运行第一条命令，在另一终端执行第二条。脚本仅连接固定回环地址，检查链、分叉和 Osaka，使用随机钱包，测试时钟跟随分叉，退出恢复快照。输出写到 `/tmp/euler-osaka.jsonl`。不设置环境变量时常规测试跳过此联网分叉用例。

```sh
anvil --host 127.0.0.1 --port 19943 --hardfork osaka --fork-block-number 26717329 --fork-url https://eth-mainnet.public.blastapi.io --no-rate-limit --silent
OSAKA_EULER=1 npx vitest run scripts/stage3-a/euler.fork.test.ts
```

### 3A 复验补充

自定义 LTV 上限相等及相邻一个 WAD 最小单位时显示全部精度。ERC-4626 和 LitePSM 的预估净折价按未打折的 previewDeposit / previewRedeem 计算，按每腿真实数量查双向预览，单列最大转换损耗和用户滑点。份额价格上限、最差仓位和偿付判断仍用原交易预算。

EVC 扫描需要支持历史 eth_getLogs、匹配区块的 eth_getBlockReceipts，以及报价区块的状态读取。可读历史 owner 能缩短回溯。范围报错或达到 1,000 条会二分重试，另查返回区块之间及两端的空隙，按区块回执核对同块事件。分页对象、数量不符、单块仍受限、超过 512 段或历史不可用均停止。需使用能完整返回匹配日志和回执的 RPC。对无提示返回空集或日志和回执同步遗漏的服务无法独立证明完整性。

## B 批实现与验收

以下初验记录对应 `08222a7`。关于授权复用、基础市场 Max 和会话禁用的现行规则见[验收修复与逐路由检查](#s3b-budget)。

### 入口和成交边界

Ethereum 工作台的 `market=aave` 与 `market=spark` 对应上述 WETH 和 USDC 两个固定市场。基础市场保留独立操作。两池各自从 Provider 发现 Pool 和 oracle，核对 Pool、两枚 aToken、可变债务代币、修订、底层精度和全账户计算结果。复用第二阶段的逐笔 [Pool 校验](../app/lib/pool/actions.ts)。非零 e-mode、隔离、siloed、稳定债务、额外启用的抵押或额外债务均不开放。其他币种会改变账户借款能力和中间可取额度，也会破坏单一借款清偿后全退的假设。

- [钱包执行](../app/lib/leverage/pool/execute.ts)只接受 [EIP-5792](https://eips.ethereum.org/EIPS/eip-5792) 的 supported。精确授权、消费和清零放在同一笔 atomicRequired 请求内。只用借款人自身作为调用者，完全不签信用委托，不启用或变更钱包代码。跟踪 wallet_getCallsStatus，核对 id、链、atomic、成功状态、唯一回执哈希和实际链上回执。失败也保留已知哈希。依赖钱包兑现原子语义，不支持 ready 升级、拆单或多个回执。
- [定价和签前重建](../app/lib/leverage/pool/plan.ts)读取同一区块的状态。按固定 Uni V3 500 单跳在链上报价，最低输出取用户滑点、1 bp 刷新保护及所需还款三个下限的最大值。每项允许损失均向下取整。全退使用反向 exact-output 报价求卖量，再用正向 exact-input 复验。确认后锁定卖量、最低输出、预算、调用和收款人。自有投入可为零，此时先前必须已启用 WETH 抵押。新增借款的可变利率按该池 USDC 当前储备值比较，签前不得上升，后续利率可浮动。没有新增借款手续费、聚合器分成或闪贷费。
- [风险投影](../app/lib/leverage/pool/project.ts)按执行顺序验证。先存本金、借款，再回存最低换出额，多余 WETH 留在钱包。部分去杠杆固定卖量与还款上限，净输出包括实际减债和返现。直接钱包先取后还，闪贷先还后取。按指数区分新本金、旧债和舍入。预估净成本按报价和实际指数舍入计算，另用最低输出复核 100 bp 上限。滑点预算单列。最差 HF 与 LTV 包含原确认旧债的 10 bp 计息额度，检查中间 HF 及最终绝对阈值。HF 低于 1.05 要另行确认。自定义阈值、报价时的指数、精确卖量和利率仅在签名前复核，入块时由协议执行偿付检查及 DEX 下限。
- 两条路线都要求 RPC 支持 eth_simulateV1。用钱包地址依次模拟全部调用及后置查询，复核 [事件、转账和余额](../app/lib/leverage/pool/receipt.ts)。不具备这些能力、签前重建超过 30 秒、报价和模拟跨块、scaled 本金或仓位改变时停止。签后仍可能有其他交易插入。部分交易没有链上仓位快照断言，回执发现偏差会报告核验失败，不能撤销已成交交易。

### 全退与 EOA 例外

全退先卖固定 X。只给 Pool 确认时的 K 额度，钱包对自己调用 `repay(USDC, uint256.max, 2, U)`，同批清零授权，再 `withdraw(WETH, uint256.max, U)`。两个已核验版本的 MAX 自还根据执行时的全部可变债务扣款，超 K 时 USDC 拉款失败，整批回退。全退会取回入块前额外存入的 WETH，不会增加卖量。两侧 scaled 余额在模拟和成交后均须为零。保证范围为所选 Pool 的 WETH 和可变 USDC 仓位。

本批按需求调整原先的普通钱包范围。只开放 Aave Core 的部分去杠杆。核对迁移器 AAVE_V3_POOL、Augustus 注册表和 Morpho 流动性。[编码器](../app/lib/leverage/pool/route.ts)本地生成无 partner 费用的单跳数据，callbackHash 绑定全部内部调用，所有 skipRevert 为 false。先独立精确授权 aWETH 给 GA1，复用相等值，替换前先归零。拒签、回退可在交易步骤或工作台撤销。正常成交后额度耗尽并读回。扫回迁移器和 ParaswapAdapter 的两种底层币及 GA1 的 USDC 找零。拒绝中转历史余额，复查迁移器至 Pool 和 ParaswapAdapter 至 Augustus 的临时额度。GA1 至 Morpho 的协议常驻额度沿用设计例外。该 Augustus 方法没有链上截止时间，页面时间限制签名。Spark 无对应的已验证适配器，标准钱包继续用基础借还。

### Osaka 分叉复现

启动两个独立的干净分叉，在仓库根执行检查。可替换同区块归档上游。两个测试只向固定回环端口发交易，结束恢复快照。测试钱包在本地用已部署的 MetaMask 实现模拟原子执行，EOA 独立备仓。生产路径不包含测试钱包的代码指定操作。

```sh
anvil --host 127.0.0.1 --port 19953 --hardfork osaka --fork-url https://eth.drpc.org --fork-block-number 26717329 --no-rate-limit --silent
anvil --host 127.0.0.1 --port 19943 --hardfork osaka --fork-url https://eth.drpc.org --fork-block-number 26717329 --no-rate-limit --silent
export OSAKA_POOL=1 OSAKA_EULER=1
npm run typecheck && npm run build && npm test
```

[分叉用例](../scripts/stage3-b/pool.fork.test.ts)输出到 `/tmp/pool-osaka.jsonl`。[原始记录](../scripts/stage3-b/pool-osaka.jsonl)中 supply 和 debt 为两侧 scaled 余额，collateral 和 owed 为底层最小单位。每笔日志依次为发出地址、topics、data。权限审计先记录钱包本次 token/spender 额度，再按 [probes](../app/lib/leverage/pool/state.ts) 顺序记录中转余额、临时额度及各相关地址的借款委托。独立快照可重用区块号及交易哈希。

| 钱包与协议 | 开仓后 USDC 债务 | 再借 2 USDC 后 | 还 15 USDC 后 | 全退实际还款 | 全退返还 WETH |
|---|---:|---:|---:|---:|---:|
| 原子钱包 Aave | 60.000001 | 62.000002 | 47.000003 | 47.000004 | 0.199459602043670918 |
| 原子钱包 Spark | 60 | 62 | 47.000001 | 47.000001 | 0.199459603303305512 |
| 普通 EOA Aave | 基础市场借 60 | — | 45.000003 | — | — |

两池都投入 0.2 WETH，部分卖 0.010009740109662485 WETH，EOA 闪贷还款 15 USDC、找零 0.734233 USDC。两次原子全退分别卖 0.029930137847562730 和 0.029930136575211258 WETH。两侧 scaled 余额、临时权限和中转残余全部归零。

两池预签 nonce n+1 的退出，用 n 分别新增 1 个 USDC 最小单位和 1 USDC。小额分支清仓，大额分支回退、零日志，钱包余额和份额保持不变。另测自然计息、签前和模拟期间增借、HF/LTV 相等及收紧一个 WAD 单位、低 HF 确认、历史余额、批准后取消与撤销。EOA 签后增借两组仍按固定卖量和还款上限执行，核验均检测到仓位偏差。UI 另用注入钱包执行 Aave 开仓、部分和全退。

[回归索引](../scripts/stage3-b/regression.tsv)记录本轮 Euler 分叉、Morpho 三路线的 9 个动作和 12 笔回执，以及 Aave Core 和 SparkLend 基础供取、抵押开关、借还各 11 笔。浏览器另实测普通 EOA 仅发送 aWETH approve 和 Bundler3 multicall 两笔。按 3A 原用例，ERC-4626 与 LitePSM 投入 1 USDC、闪贷 2 USDC，滑点 0、30、101 bp 时净成本均为 1 bp，无舍入警告。投入 0.00002 USDC、闪贷 0.00004 USDC 仍因实际舍入过大禁止。Dashboard 回放比较原有 Morpho 正文、行和警告，19 组完全一致，7 组仅 HF 由 0.999 变为复算值 0.999997，不含 Other Protocols 和 Merkl。启用两个分叉时 364 项测试全部通过。

<a id="s3b-budget"></a>

### B 批验收修复与逐路由检查

> 以下记录对应 `5d7bab9` 的验收版本。第二阶段基础市场已恢复普通 EOA 的 Max 还款，现行规则见[第二阶段还款说明](MULTI_PROTOCOL_PLAN.md#stage-2-max-repayment)。第三阶段杠杆全退的原子要求保持不变。

凡是钱包实际扣款额由执行时的债务或份额决定、需要授权限制支出的步骤，都由同一签名覆盖 `approve(0) → approve(K) → 还款 → approve(0)`。K 为确认的有限支出上限。即使预览时额度为零、恰好为 K 或高于 K，也写入完整序列。已有授权不参与预算计算。回退会恢复执行前的状态，包括外部在签名后提高的授权。只有成功执行的批次才能清除该授权。

[基础交易执行器](../app/lib/tx/atomic.ts)将 Max 还款表示为单个不可拆分的步骤。签名前用 `eth_simulateV1` 模拟完整顺序并检查最后的额度，要求当前链上的钱包能力为 `supported`。不支持原子执行的钱包仍可手动输入金额做协议允许的定额还款。不会把全还拆成多次签名，也不会申请钱包升级。

| 路径 | 钱包扣款边界和检查结果 |
|---|---|
| Aave Core、SparkLend 杠杆 | [两池全退](../app/lib/leverage/pool/route.ts)对 USDC 执行完整四步，再取回剩余 WETH。开仓、追加、部分还款和单跳兑换按签名中的固定数量执行，批内也重写精确授权并清理。 |
| Aave 普通 EOA 部分去杠杆 | GA1 从钱包拉取的 aWETH 数量固定为卖量。迁移器按固定 USDC 上限还款，MAX 提取和扫回仅处理适配器持有的余额。没有 EOA 全退。 |
| Euler 杠杆 | 开仓 `deposit(seed)` 固定钱包输入。部分减仓按指定上限调用 `repayWithShares`。全退换出 K，调用 `repayWithShares(K−4)`，为资产与份额双向转换的舍入预留 4 个 USDC 最小单位，另有 `verifyDebtMax(0)` 和关闭控制器。MAX 赎回子账户份额，不从钱包拉 USDC。 |
| 第二阶段 Aave、Spark | `repay(MAX)` 使用原子四步。原先按已有授权选取缓冲额的逻辑已删除。手填还款传入固定金额，Pool 按实际债务封顶。 |
| 第二阶段 Euler、Fluid T1 | EVC 内的 `repay(MAX)` 和 T1 的 `operate(..., minInt256, ...)` 都由钱包原子四步包住。Euler 授权对象为债务库，调用对象为 EVC。 |
| Morpho Blue 和 Lista Moolah 基础市场 | 按份额清偿时所需资产会随指数变化，改为原子四步。份额参数仍绑定确认时的份额。 |
| Morpho ERC-4626 杠杆 | 钱包只按固定 `walletAssets` 转入。全退由 GA1 用闪贷和适配器内资金按实时份额还款，签名约束份额价格，没有钱包的全额拉取。 |
| Morpho LitePSM 杠杆 | 钱包转入量固定。有无闪贷两种情况下 Bundler3 都先归零，再按卖量授权 wrapper，卖出后清零。退出沿用 Velora。 |
| Morpho Velora 杠杆 | 开仓固定钱包转入量，退出固定卖出抵押量。GA1 的 MAX 还款消耗适配器内资产，无法扩大钱包扣款。 |
| ERC-4626 直接及 GA1 保护路径 | 直接存款写入具体资产数，赎回写入份额数。GA1 的 `erc20TransferFrom` 写入资产或份额上限，剩余份额以 `erc20Transfer(MAX)` 返还。钱包拉款参数拒绝 MAX 哨兵。 |

GA1 → Morpho 常驻授权属于协议配置。表中的钱包上限不等同于协议适配器自身余额的上限。定额拉款独立于钱包额度，允许复用相等授权，成交后读回并撤销余量。

### 钱包异常、日志和成交反馈

- 钱包返回非原子、多笔回执、无法确认的状态或成功但无法通过成交核验时，停止原子执行。按钱包连接器记录会话异常，重新连接和刷新页面仍禁用。按账户、链、代币和 spender 逐项读回，非零额度给出撤销按钮，读取失败保留未知额度的撤销入口。撤销单独签名，应用不自动补发未执行的交易。
- [Euler operator 扫描](../app/lib/leverage/euler/operators.ts)按块和日志索引一一匹配两路结果，比较 blockHash、transactionHash、全部 topics 和 data。重复索引、缺项和冲突均中止。若 RPC 两路同时漏报，仍依赖上游的完整性。
- Pool 成交区同时列出请求上限、实际还款、正常返还和各币种的额外扫回。用成交区块供应指数计算正常 aToken 舍入和原抵押份额的返还。Euler 合并赎回时另列新增抵押份额。EOA 签后增借仍可能成交，仓位不符时保留哈希、已核实的实还、余债和避免重复执行的提醒。缺少证据时标明未核实。

### 修复后复测

复用上方两个 Osaka 分叉命令，运行[两池用例](../scripts/stage3-b/pool.fork.test.ts)及 [Euler 用例](../scripts/stage3-a/euler.fork.test.ts)。以下哈希仅用于区分本地快照分支。

| 协议 | 签前 USDC 授权和 K | 签后增借 / 授权提高至 | 预签退出结果 | 本地交易哈希 |
|---|---:|---:|---|---|
| Aave Core | 67.067001 | 1 / 75 | 回退，零日志 | `0x68d8c50936658937bcb9bb3054531d27b8c678353b6d162c895c7b228e90bbb6` |
| SparkLend | 67.067001 | 1 / 75 | 回退，零日志 | `0xccaf2096607c168721be8f337c53a0f7daaa47425473a6ac01caee1afae1186b` |

- 两池各完成开仓、追加、部分还款、全退。对每个调用位置分别插入失败，两个市场各 33 次回退。另在 K 和 K 加一个最小单位的授权下预签，增债并改授权后回退，核对钱包两币、scaled 余额和授权与执行前相同。
- 只执行首笔授权的钱包留下 0.2 WETH。工作台读回并撤销至零，刷新后同一钱包仍无法使用 Spark 原子路线。EOA 签后另转入 0.00001 WETH 和 0.009999 USDC，两笔额外扫回分别列出。
- Euler 在真实授权日志上替换回执的 operator，保留条数，扫描中止。正常杠杆、提前还款、全退、小额债务经基础市场原子清偿和撤销 operator 均在本地分叉复测。
- 复跑 Morpho 三条路线的开仓、部分和全退，9 个动作、12 笔回执成功，最终债务份额和抵押均为零。第二阶段抽测 Aave 和 Spark 各 9 笔，Max 还款由原来的三笔合并为一笔，各自还清且无剩余额度。
- Ethereum 分叉的 Fluid T1 #14 从新增抵押到取回共 9 笔。Max 还款解码后依次为归零、授权 30.030007 USDC、还款和清零。实际支付 30.000007 USDC，余债和授权均为零。
- Ethereum 分叉的 Lista Moolah（`0x497257af…`）完成 7 个动作、10 笔交易。按份额全还的批内授权 0.036036000149730501 WETH，实际扣款 0.036000000204941017 WETH，余债和授权均为零。
- Dashboard 原有 Morpho 正文、行和告警回放 26 组，19 组完全相同，7 组只有 HF 精度变化，整数复算确认显示 0.999997。回放范围不含其他协议及 Merkl 区域。
- 设置 `OSAKA_POOL=1` 和 `OSAKA_EULER=1` 后执行 `npm run typecheck && npm run build && npm test`。类型检查和构建通过，35 个测试文件共 385 项通过，零跳过。构建仍提示部分分块超过 500 kB。

## C 批实现与验收

### 3B 遗留项

- Blue 和 Lista 的 Max 按确认份额还款。[两种钱包共用成交核验](../app/lib/tx/atomic.ts)，在成交区块读剩余份额。有余债就按该块市场总额向上折算，提示再次还款。无法换算时显示剩余份额，读取失败时提示未核实。保留哈希，继续清理分笔授权，余债本身不触发钱包拆批告警。
- 基础市场第一次重建和以后每次重建均校验原 K。即使余额只少一个最小单位且仍够清偿，也须重新确认。分笔签名前说明还款回退后先前授权仍在。浏览器在 Aave Core 分叉上让还款因 gas 不足回退，界面保留回退哈希并显示 Clear this approval。点击后链上授权从 10.010001 USDC 归零，债务仍为 10.000001 USDC。
- Euler 小额仓位可用普通钱包在基础市场选择原来的 EVC 子账户编号和抵押库，先用钱包 USDC 全还，再取回抵押。0.002 USDC 测例的 K 为 0.002002，实还 0.002001，余债及授权为零。杠杆全退的 K−4 见上方路由表。

### Fluid T1 #14 的执行边界

入口为 Ethereum 杠杆工作台的 Fluid T1 #14 或对应市场页。只列出当前钱包在该库的 NFT。新用户先在基础市场单独存入 wstETH 建仓。没有可用的原子钱包时保留基础市场操作。钱包必须已启用 EIP-5792 原子调用，RPC 需要支持 `eth_simulateV1` 完整模拟。

[状态读取](../app/lib/leverage/fluid/state.ts)复用 2B 的 T1 类型、代币精度、双价格、指数、清算及 Liquidity 最小额检查。另核对 Factory.ownerOf、vaultByNftId、原始槽、Liquidity、oracle 和库地址，拒绝已清算仓位。[逐腿投影](../app/lib/leverage/fluid/project.ts)从压缩后的抵押和 dust 恢复下一次 operate 的原始债务。分别计算每步的 tick 舍入、旧债利息、借款费、净成本和滑点。先取或先借这一步单独检查 CF、清算上限、现金及 gap，用户 HF/LTV 以最差结果比较。净得低于预言机价值 99% 时停止。

[钱包调用](../app/lib/leverage/fluid/route.ts)只涉及该库、两种 ERC-20 和 Uniswap V3 SwapRouter。钱包直接调用自己的 NFT，将 USDC 经 WETH 换成 wstETH，或按相反方向卖出。中间 WETH 经过路由器，最终输出直接给钱包。加杠杆只回存最小输出，部分去杠杆固定卖量和还款额，差额留在钱包。每个拉币方都在同批先归零、精确授权、消费、再归零。

**全额退出。** 第一次取出 X 会改变 tick。[报价器](../app/lib/leverage/fluid/plan.ts)用取款后的原始债务和借款指数重算全还成本，再加向下取整的 10 bp。反向询价求覆盖 K 的卖量，重复到 K 稳定，并正向复查。确认后冻结 X、K、最小输出和截止时间。卖币最小输出至少为 K。钱包只批准 K 给 vault，再调用 [operate](https://github.com/Instadapp/fluid-contracts-public/blob/404d73f91e6806f881f8dabeb30494f93f9e99b7/contracts/protocols/vault/vaultT1/coreModule/main.sol) 的双 `type(int256).min`。协议按执行时的债务全还并全取，清空两个原始余额。若所需 USDC 超过 K，拉款失败令取款、换币和授权一并回退。新增借款在 K 内也会被清偿，新增抵押一并退给钱包。NFT 不销毁、不转移，空仓仍保留编号和元数据。

**保护期限。** 报价及签前重建使用固定区块，模拟后重读仓位、权限、价格和配置。即使只增加很小的本金也须重新确认。借款 APR 变化、费率或绝对借款费上升均拦截。签名后 Fluid 没有自定义费率、HF、LTV 的链上限价。部分操作签后可能按新仓位成交。[成交核验](../app/lib/leverage/fluid/receipt.ts)按成交区块指数复算并报告偏差。对全退另验双零余额与 NFT 归属。模拟和回执核对两次 LogOperate、两跳转账、授权事件、授权余量和三种代币的路由器余额。

### Osaka 分叉复现

在独立终端启动四个干净节点。以下命令使用 Ethereum 26717329，测试仅对固定回环端口发交易，结束时恢复快照。

```sh
for port in 19943 19953 19963 19973; do
  anvil --host 127.0.0.1 --port "$port" --hardfork osaka --fork-url https://eth.drpc.org --fork-block-number 26717329 --no-rate-limit --silent &
done
wait
```

在仓库根目录运行

```sh
export OSAKA_EULER=1 OSAKA_POOL=1 OSAKA_REPAY=1 OSAKA_FLUID=1
export VITEST_MAX_WORKERS=2
npm run typecheck && npm run build && npm test
```

[Fluid 用例](../scripts/stage3-c/fluid.fork.test.ts)将交易与成交结果写入 `/tmp/fluid-osaka.jsonl`。[本轮记录](../scripts/stage3-c/fluid-osaka.jsonl)包含独立快照分支，同一笔签名可对应不同前置状态。初始单独存入 0.2 wstETH，取得 NFT #20591。下表使用原始费率。

| 操作 | 固定卖量 | 实际借还 USDC | 成交后债务 USDC | 钱包收到的差额或剩余抵押 |
|---|---:|---:|---:|---|
| 加杠杆 | 60 USDC | 借 60 | 60.000004 | 0.000003045137811445 wstETH |
| 部分去杠杆 | 0.008 wstETH | 还 15 | 45.000010 | 0.743937 USDC |
| 全退 | 0.022888842273070875 wstETH | 还 45.000015 | 0 | 0.045 USDC 和 0.199559490710900327 wstETH |

- 三种操作分别在报价期间、签名前和预签后增加 0.012 或 1 USDC。报价期间和签名前都停止。加杠杆及部分还款预签后增债，交易可成交，核验报告实借或实还、余债和仓位偏差，按公共规则暂停本次会话的原子操作。
- 全退 K 为 45.045015 USDC。预签后额外借款并把外部额度提高为 2K，前者实扣 45.012018 USDC 且清仓，后者零日志回退，授权、钱包余额和原始槽保持执行前的值。浏览器另从工作台顺序完成加杠杆、部分去杠杆和全退，确认成交结果显示空 NFT 仍在钱包。
- 另测转出 NFT 后预签交易回退、他人 NFT、路由器历史余额、最低借款、100% withdrawal gap、借款费及利率变化。独立快照将费率调到 17 bp 后重新报价，借 60 USDC，最终债务 60.102003 USDC。加仓和部分去杠杆验证用户 HF/LTV 等于边界时通过，严格一个最小单位时停止。独立快照调整清算阈值验证低于 1.05 的专门确认。
- [回归索引](../scripts/stage3-c/regression.tsv)包含 Morpho ERC-4626、LitePSM、Velora 的 9 个动作和 12 笔回执，三组全退后份额与抵押均为零。Aave 和 Spark 基础市场普通钱包各 12 笔，使用本地无代码测试账户，结束时均无债务和剩余额度。另跑两池杠杆、Euler 杠杆和六协议 Max 用例。
- Dashboard 原 Morpho 区域正文、行和告警回放 26 组，19 组完全相同，7 组只涉及 HF 从 0.999 细化到 0.999997，整数复算一致。基线不含其他协议和 Merkl。
- 本轮四组分叉全部启用。公共 RPC 曾超时和限流，最终使用两个测试进程并对上游读取限速重试。四个节点起始区块哈希一致，结束后均恢复到 26717329。类型检查、构建通过，38 个测试文件的 426 项全部通过，零跳过。Vite 仍提示部分分块大于 500 kB。
