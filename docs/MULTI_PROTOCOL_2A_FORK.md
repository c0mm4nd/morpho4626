# 第二阶段 A 批分叉验证

## 环境与口径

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
