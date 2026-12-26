# 第二阶段 B 批分叉验证与 2A 复测

仅向本机 Osaka Anvil 广播。主路径从已备资的钱包 `0xf39Fd6e51aad88F6F4ce6aB8827279cffFb92266` 开始。备资使用本地包装 ETH 和模拟持币地址转账。各市场独立快照，执行结束后回滚。分叉中的交易哈希不能在公网查询。

[44 笔成功交易的逐笔记录](MULTI_PROTOCOL_2B_RECEIPTS.tsv) 按最小单位列出钱包净变化、执行后授权、供应、债务、抵押、NFT、子账户资产及份额、controller、WAD 健康度和事件顺序。无债务时健康度记录为 uint256 最大值。授权交易后暂时出现的额度由对应调用消耗或由紧随其后的撤销清零。最后一列记录本次采集的回执反馈，Max 行的输入值为签名前估计值。每条主路径结束时钱包对本次 spender 的两种授权、供应、债务和抵押均为 0。

## 主路径

|分叉链与区块|市场|供应 / 抵押|借入|借后 HF|部分还款|Max 实扣|交易数|
|---|---|---|---|---:|---|---|---:|
|Ethereum 26717329|Lista 0x497257af|0.2 WETH / 0.1 wstETH|0.05 WETH|2.418402|0.01 WETH|0.040000000000000001 WETH|12|
|BNB Chain 141676570|Lista 0x88fc67f8|200 USD1 / 0.1 BTCB|100 USD1|42.338912|10 USD1|90.0000001468980412 USD1|12|
|Ethereum 26717329|Euler eUSDC-2|0.1 WETH|40 USDC|3.371068|10 USDC|30.000001 USDC|9|
|Ethereum 26717329|Fluid T1 #14|0.1 + 0.1 wstETH|40 USDC|8.637457|10 USDC|30.000007 USDC|11|

- Lista 两个市场均全取抵押和供应。Ethereum 的市场 ID 为 `0x497257af5216a1ab40a6671a05c69946c2df942a4d4d07a5f0081355eea1aa7b`，BNB Chain 为 `0x88fc67f80bc90b7f089d186d8fcf2aa05b100f4268c02a5cf0d88e64602f7702`。最终分别取出 0.200000000253725118 WETH、200.000000300224259844 USD1。
- Euler 使用子账户 1，抵押库 `0xD8b27CF359b7D15710a5BE299AF6e7Bf904984C2`，借款库 `0x797dd80692c3b2dadabce8e30c07fde5307d48a9`。借款直达钱包。全还同批解除 controller。赎回 0.100000000307202203 WETH 后，子账户的两种底层资产和抵押份额为 0。抵押开关保持开启，无新增 operator。
- Fluid 的 `0x1982cc7b1570c2503282d0a0b41f69b3b28fdcc3` 新建 NFT #20591，随后在同一 NFT 上追加、借还和全取。NFT 仍属于钱包，最后收到 0.200000000005660814 wstETH。解析器估计与实际相差 1 个最小单位，符合合约全取舍入。
- 另用 Playwright 注入 Anvil 账户，回放目录 API，交易查询与签名走分叉。四个市场的页面分别完成上述操作序列，另有 44 笔成功回执。BNB 页面回放仅保留目标市场，借入 40 USD1。长时间推进分叉会触发 BNB 预言机过期，实测交易被阻止。复测把浏览器和测试时钟对齐分叉，保留真实合约读取及预言机校验。

## 约束验证

- 两条链分别读取 minLoan，得到 9568218206405603 和 15012366136357501764。各自减 1 时应用拒绝且原始借款调用回退，等于下限和加 1 时应用与 eth_call 均通过。部分还款导致余债低于下限也被拦截。Ethereum 的 0x3c5df5e6 和 BNB 的 0x22693510 读到非零 broker，交易入口被拦截。
- Euler 借款后尝试全取，EVC 的账户流动性检查失败，未发起签名。
- Fluid 最小借款 11890 个 USDC 最小单位，11889 被应用拦截，11890 和 11891 通过计划检查。独立快照只改 vault 槽 1 的 gap 字段，从 5% 调到 100%，可取额从 200000000001092433 变成 0。应用拦截，直接模拟同样回退。恢复快照后相同调用通过。

## 2A 复测

- Ethereum 26716965 上的 Core 和 SparkLend 分别借 10 USDC，输入 9。对照组均扣 9。关闭自动出块并在签名后让第二个账户抢先代还 3，钱包分别扣 7.000002 和 7.000001。页面显示实扣、已还清及原请求，自动撤销后授权为 0。另测两池拒签撤销，各剩 1.999999 USDC，独立撤销后均为 0。
- 同一分叉复用 2A 验收的 sUSDC 签名后变价样本，理论下限 8918469968362699765，多 1314 个单位仍回退，多 1315 个单位成交。另用当前 UI 存入 10 USDC，sUSDC、Lista USDC Savings 显示的最低份额分别为 8.918450371401653642 和 9.933291951608956671，与实际 calldata 的 E27 反算值一致。
- Base 74279279 上 Fluid fUSDC 存 10 USDC，取 3，再全赎。部分取出时转入 2611719，烧掉 2611458，应退 261，实退 539981。页面单列 539720 个适配器历史份额最小单位。其后全赎含这些额外份额，不能把钱包最终多出的 0.620020 USDC 计作收益。GA1 原有 493 个 USDC 最小单位保持不变，钱包及本次使用的授权均清零。没有清理其他用户或共享合约的既有授权。

## 98d6c07 验收修复复测

本轮沿用验收的 Osaka 分叉、目录快照和本机注入钱包。下表为修复后的 UI 成交与回执核对记录，金额使用各代币的最小单位。

| 场景 | 设置 | 实测 |
| --- | --- | --- |
| Fluid T1 #14 借款 | Ethereum 26717329，固定时间戳 1798322312，抵押 8000000000000 wstETH，借入 12000 USDC | 抵押入账 7999999999999，预览和成交债务均为 12002，HF 均为 1151469119333294922 WAD，差 0 bp |
| Fluid 全还 | 同一 NFT，借款指数 1188913396460 | 全还模拟需要 12004。钱包 12002 时 Max 提示缺口，未请求授权。钱包 12004 时授权和实扣均为 12004，债务和额度归零 |
| 授权后失败 | 钱包充足，授权 12016。分别在授权后转走余额、拒签操作、签名时转走余额令交易回退 | 每次都从失败步骤点击 `Clear this approval`，核对 USDC 的 `approve(vault, 0)` 及授权余额 0 |
| Fluid fUSDC | Ethereum 26716965，时间戳 1798323755，存入 10000000，现金限制为 3000000 | `maxRedeem` 为 2427198，`previewWithdraw` 为 2427199。Max 经 GA1 转入 2427441 份，烧掉 2427199 份，退回 242 份，钱包收到 3000000，授权余额 0 |

Fluid 对照 [T1 operate](https://github.com/Instadapp/fluid-contracts-public/blob/404d73f91e6806f881f8dabeb30494f93f9e99b7/contracts/protocols/vault/vaultT1/coreModule/main.sol)、[tick 更新](https://github.com/Instadapp/fluid-contracts-public/blob/404d73f91e6806f881f8dabeb30494f93f9e99b7/contracts/protocols/vault/vaultT1/coreModule/helpers.sol)、[resolver](https://github.com/Instadapp/fluid-contracts-public/blob/404d73f91e6806f881f8dabeb30494f93f9e99b7/contracts/periphery/resolvers/vault/main.sol) 和 [#14 部署版本](https://etherscan.io/address/0x1982cc7b1570c2503282d0a0b41f69b3b28fdcc3#code)。新旧合约对借款手续费的舍入方向不同。预览分别计算两种费率舍入后的仓位，取较高债务。全还依据已存储的仓位计算，无需推测历史手续费。

四条主路径沿用上表分叉区块。Lista Ethereum 借 0.048 WETH，Lista BNB 借 60 USD1，Euler eUSDC-2 和 Fluid #14 各借 42 USDC。逐笔核对 44 笔成功回执、钱包变化及授权，最终债务、供应、抵押和本次授权均为 0。2A 抽测 Core 与 SparkLend 的并发代还，另在拒签最后一步撤销后从失败步骤重试，两池的残余授权均从 1999999 降至 0。Morpho V1 的 Steakhouse USDC 存入 1 USDC 后全赎，4 笔交易均成功，份额及授权归零。
