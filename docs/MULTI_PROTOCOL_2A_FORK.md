# 第二阶段 A 批分叉验证

## 验收修复复测（基线 fafd869）

本节采用[成交一致性规则](MULTI_PROTOCOL_PLAN.md#execution-consistency-for-stage-2a)。后文“初版记录”保留旧逻辑的结果，便于追溯。

在 Ethereum 区块 26716965 启动独立的 Osaka Anvil 实例。复用验收的目录回放、Playwright 注入钱包和本地资金准备脚本。钱包与应用 RPC 仅指向本机。主路径逐笔解码交易和事件，核对资产、份额、收款人和授权。不同实例或快照之间的区块高度不可直接比较。

### 主路径

共 58 笔成功回执，含 36 笔金库交易和 22 笔 Pool 交易。金库均先存 10 再取 3，然后全赎。每次 GA1 操作核验了钱包对适配器的资产和份额授权、适配器对金库的授权、适配器资产和份额余额，均为 0。钱包对金库的直接授权也为 0。EVC 子账户收到份额，取出资产回到钱包。

|金库|执行路径|存入、部分取出、全赎区块（不含授权）|存入后份额原始值|部分取出后份额原始值|全赎实收|剩余份额|
|---|---|---|---:|---:|---:|---:|
|Lista USDC Savings|GA1|26717015 / 26717017 / 26717019|9934285401345449292|6953999780956677297|7 USDC|0|
|Fluid fUSDC|GA1|26717022 / 26717024 / 26717026|8090699|5663489|6.999999 USDC|0|
|EVK 子账户 1|EVC|26717029 / 26717030 / 26717031|8798006|6158604|6.999999 USDC|0|
|Euler Earn K3|EVC|26717034 / 26717035 / 26717036|9262981|6484086|6.999998 USDC|0|
|Spark sUSDS|GA1|26717039 / 26717041 / 26717043|8919368444568649516|6243557930185203312|7.000000153743406471 USDS|0|
|Spark sUSDC|GA1|26717046 / 26717048 / 26717050|8919368159761423276|6243557733984668999|7 USDC|0|
|EVK 主账户|EVC|26717053 / 26717054 / 26717055|8798005|6158603|6.999998 USDC|0|

两个 Pool 均供应 1 WETH、关闭并开启抵押、借 10 USDC、还 3 USDC、MAX 还清、撤销剩余额度并 MAX 取出。最终供应、债务和两种代币的授权均为 0。

|Pool|借入区块|预计 / 成交债务（USDC）|预计 / 成交 HF（截取六位）|MAX 授权 / 实扣原始值|全取区块及 WETH 实收|
|---|---:|---|---|---|---|
|Core|26717013|10.000001 / 10.000001|132.636396 / 132.636396|7007002 / 7000002|26717022 · 1.000000018850228647|
|SparkLend|26717029|9.999999 / 10.000000|135.763914 / 135.763900|7007000 / 7000000|26717038 · 1.000000017638098384|

### 签名后价格变化

用 sUSDS 页面生成的原始 Bundler3 calldata，先完成授权，再保存快照。关闭自动出块，交给 Anvil 测试账户签发，确认 receipt 仍为空后变更价格，再手动挖块。每个分支从同一操作的授权后快照开始。存入通过改变下一区块时间让利息累积。退出通过分叉内修改槽 5 的低 192 位下调 `chi`，先与 getter 核对并保留高位 `rho`。下列哈希仅属于本地分叉。

|操作|签名后变化|回执及原因|交易哈希|
|---|---|---|---|
|存 10 USDS|+180000 秒|回退，SlippageExceeded| `0x0bfa755f131f3767e6f53a600b40ad5f9b9e9c8b59c7fec9d44d79a4d4982db2` |
|存 10 USDS|+68 秒|成功，收到 8919367780018469104 份原始单位| `0x06034b154754f2baebbd223e27352186b453c01f28ebe158d0b59fdca9c6b565` |
|全赎|−2 bp|回退，SlippageExceeded| `0xad815db173473ff8d8347bdb6c31f86c45341b0fa95a909e1b092d998798b707` |
|全赎|−0.5 bp|成功，剩余 0 份| `0x528f6bbd9dd94d6c0fa7ff669edcc0d1c86edb4d26914e248fd4b424c1868d5c` |
|取 3 USDS|−2 bp|回退，SUsds/insufficient-balance| `0x5c4045f03e37e3c6f073a7787c0abc86dfa47e8ede5e7048bf43364a79edad7a` |
|取 3 USDS|−0.5 bp|成功，钱包实收 3 USDS| `0x8751ffe87cd2573d1b5715190791a1223615f9114534c34f130d4a4b7ac09042` |

存入确认上限为 1121267729609175558509967507（E27），两个分支的实际价格分别为 1121394298761020814896704329 和 1121155696976909865559141790。存入和全赎的回退追踪均返回 `0x8199f5f3`。部分取出只转入最多可烧毁的份额，超限时金库先因份额不足回退。失败分支的资产和份额保持不变，先前独立交易的授权仍在，需要单独撤销。成功分支的授权和适配器余量均为 0。

### 异常与边界

- EVK 存入 100 个 USDC 最小单位，预览铸造 87、可赎 98，损失 2%，按钮禁用。存入 1000 时可赎 999，损失 0.1%，警告且可执行。sUSDS 授权后、请求存入签名前，将价格提高 2 bp，仅有授权签名，页面要求重新确认。
- Fluid 钱包 2000 → 1999 USDC 仍可存 10，余额降到 1997 时存 1998 被拦截。两池由第三方取出 0.5 USDC 仍允许借款。单独注入借款资产价格下降 1% 时到达签名，反向上调 1% 和流动性不足均无签名。两池利息推进 85 秒后 MAX 授权仍可请求。钱包仅有 10000088 个原始单位时，批准额均受该余额限制。
- 两个真实负债地址通过同区块 Multicall3 依次读账户、模拟操作、再读账户。部分取出、安全上限和借款共 6 次，前后 HF 原始整数均匹配。安全上限后分别为 1000000000000632089 和 1000000000000000000，再多 1 wei 均回退。
- 分叉内配置 frozen 且未 paused 时，两池模拟还款 1 USDC、取出 0.01 WETH 均成功，页面均放行。无债时实际关闭及开启抵押均成功。人为设置旧隔离及 siloed 位，Core revision 12 模拟均允许，SparkLend revision 4 分别回退 53 和 89，页面与合约一致。暂停、供应及借款上限、e-mode 限制均被拦截。
- EVK 存款授权后拒签并开启 lockdown，重新加载仍可清除 2000000 授权。两池在 paused 时均能撤销。注入 Multicall3 空返回后，Core 预览读取失败、Spark 目录也不可用，仍能通过单独的合约读取撤销到 0。Spark 清零交易为 `0xba343a6958841f38e867097a9086dcaf281fd4faae57e963af2117a655a53082`。
- Fluid 和 Lista 现金不足、EVK controller、K3 策略受限及存款队列清空均无签名。另回归了 Morpho V1 存入与全赎、Fluid 和 Core 离线禁用及恢复。仅测试了 Ethereum 分叉。目录回放、合约配置修改和 RPC 注入均为测试条件。

---


## 初版记录（fafd869 修复前）

- Ethereum 区块 `26716965`，Anvil 1.4.4，使用 `anvil --hardfork osaka --fork-url "$ETH_RPC" --fork-block-number 26716965 --port 18545`。下表区块均属本地分叉。
- Playwright Chromium 打开应用详情页，注入 EIP-1193 测试钱包 `0xf39Fd6e51aad88F6F4ce6aB8827279cffFb92266`。钱包和应用都连接本机 Anvil。通过本地 impersonation 转入 USDC 和 USDS，用测试 ETH 包装 WETH。未广播主网交易。
- 回放第一阶段保存的官方列表响应以固定上架产品。余额、预览、合约校验、模拟、交易和回执均来自 Anvil。冷启动后复用同一条分叉，测试途中的空块和真实经过的秒数会影响利息和末位舍入。
- 下表列出关键事件。逐笔核对 receipts、调用数据、余额和 allowance。HF 保留六位小数，向下取整。供应和债务均以底层资产计量。

## ERC-4626

每项均从钱包存入 10 单位资产，依次出现精确 `Approval`、`Deposit` 和全额 `redeem(shares)` 的 `Withdraw`。每笔存入后 allowance 均为 0，每笔取出后份额与 allowance 均为 0。Euler 交易经 EVC batch，EVK 使用子账户 1，Earn 使用主账户。表中份额为原始整数。

|产品|授权、存入、取出区块|存入后份额|钱包实收|
|---|---|---:|---:|
|Lista USDC Savings|26717038–40|9934285418571768609|10 USDC|
|Fluid fUSDC|26717042–44|8090726|9.999999 USDC|
|Euler EVK eUSDC-2|26717046–48|8798015|9.999999 USDC|
|Euler Earn K3 Capital Earn USDC|26717050–52|9262990|9.999999 USDC|
|Spark sUSDS|26717054–56|8919390986562030685|10.000000082784910668 USDS|
|Spark sUSDC|26717058–60|8919390807238508048|10 USDC|

## Pool

两组均使用 WETH 抵押和 USDC 浮息债务。开关事件简写为 Enabled 和 Disabled，对应 `ReserveUsedAsCollateralEnabled` 与 `ReserveUsedAsCollateralDisabled`。Approval 括号内是代币原始整数。MAX 表示从 calldata 验证了 uint256 最大值。每行末列为该操作后对 Pool 的额度。

### Aave Core

|区块|事件与调用|钱包变化|WETH 供应余额|USDC 债务|HF|剩余额度|
|---|---|---:|---:|---:|---:|---:|
|26717062, 26717063|Approval(1000000000000000000), Enabled, Supply|-1 WETH|0.999999999999999999|0|∞|0|
|26717064|Disabled|0|1.000000001675575174|0|∞|0|
|26717065|Enabled|0|1.000000002513362762|0|∞|0|
|26717067|Borrow|10 USDC|1.000000005026725524|10.000001|132.636396|0|
|26717070|Approval(3000000)|0|1.000000010472344843|10.000001|132.636397|3 USDC|
|26717089|Repay(partial)|-3 USDC|1.000000041470485583|7.000002|189.480538|0|
|26717090, 26717091, 26717092|Approval(7007002), Repay(MAX), Approval(0)|-7.000002 USDC|1.000000043983848346|0|∞|0|
|26717094|Disabled, Withdraw(MAX)|1.000000048591680077 WETH|0|0|∞|0|

### SparkLend

|区块|事件与调用|钱包变化|WETH 供应余额|USDC 债务|HF|剩余额度|
|---|---|---:|---:|---:|---:|---:|
|26717072, 26717073|Approval(1000000000000000000), Enabled, Supply|-1 WETH|1|0|∞|0|
|26717074|Disabled|0|1.000000002004328202|0|∞|0|
|26717075|Enabled|0|1.000000002806059483|0|∞|0|
|26717077|Borrow|10 USDC|1.000000004810387684|10.000001|135.763887|0|
|26717080, 26717081|Approval(3000000), Repay(partial)|-3 USDC|1.000000010021641009|7.000001|193.948402|0|
|26717082, 26717083, 26717084|Approval(7007001), Repay(MAX), Approval(0)|-7.000001 USDC|1.000000012025969211|0|∞|0|
|26717086|Disabled, Withdraw(MAX)|1.000000016836356895 WETH|0|0|∞|0|

## 拦截与恢复

- Aave Core 在区块 26717070 确认部分还款授权后，预计 HF 从 189.480559 降至 189.480532。未请求还款签名。重新确认后在 26717089 复用原额度，实际偿还 3 USDC。
- 较早一轮 Aave MAX 授权后债务从 7.000002 变为 7.000003 USDC。守卫停止执行。新预览复用 7.007002 USDC 额度，在区块 26717019 还清，26717020 清零。若用户中断签名，可从面板单独撤销额度。
- 负债约 10 USDC 时，Aave 和 Spark 的 Max 分别填入 0.992460597982432615 和 0.992634277379548784 WETH。两者预计 HF 均显示 1.000000，勾选风险确认前无法执行，勾选后可执行。改填 0.999 WETH 后预计 HF 分别为 0.132637 和 0.135764，均禁用执行。上述危险取款均未发送。
- Chromium 断网时，Fluid 存入、Aave 供应按钮均禁用，网络恢复后均恢复可用。
- 分叉测试覆盖 Ethereum 普通账户场景。e-mode、isolation ceiling、siloed、上限、暂停、异步赎回及预言机异常另由单测覆盖。桥接 sUSDS 未接入 PSM3。只支持浮息借还，Spark 既有稳定利率债务计入 HF。

## 实现依据

[Aave Pool 与 GenericLogic](https://github.com/aave-dao/aave-v3-origin/tree/main/src/contracts/protocol)、[Aave 地址簿](https://github.com/aave-dao/aave-address-book/tree/main/src)、[旧版 V3 舍入和风控](https://github.com/aave/aave-v3-core/tree/master/contracts/protocol/libraries/logic)、[Spark 地址簿](https://github.com/sparkdotfi/spark-address-registry/tree/master/src)、[Euler EVC](https://github.com/euler-xyz/ethereum-vault-connector/blob/master/docs/whitepaper.md)、[EVK](https://github.com/euler-xyz/euler-vault-kit/blob/master/src/EVault/modules/Vault.sol)、[Euler Earn](https://github.com/euler-xyz/euler-earn)、[Lista Lending SDK](https://github.com/lista-dao/lending-sdk)、[Fluid fToken](https://github.com/Instadapp/fluid-contracts-public/blob/main/contracts/protocols/lending/fToken/main.sol)。
