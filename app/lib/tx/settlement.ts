import { erc20Abi, erc4626Abi, formatUnits, isAddressEqual, parseAbi, parseEventLogs, type Address, type TransactionReceipt } from 'viem'

const events = parseAbi([
  'event Repay(address indexed reserve,address indexed user,address indexed repayer,uint256 amount,bool useATokens)',
  'event Withdraw(address indexed reserve,address indexed user,address indexed to,uint256 amount)',
])
export type Settlement = (receipt: TransactionReceipt) => string | undefined

export function transfers(receipt: TransactionReceipt, token: Address, from?: Address, to?: Address) {
  return parseEventLogs({ abi: erc20Abi, eventName: 'Transfer', logs: receipt.logs })
    .filter(e => isAddressEqual(e.address, token) && (!from || isAddressEqual(e.args.from, from)) && (!to || isAddressEqual(e.args.to, to)))
    .reduce((sum, e) => sum + e.args.value, 0n)
}

export function filled(verb: string, actual: bigint, requested: bigint, decimals: number, symbol: string, cleared = false, estimated = false) {
  const details = [cleared && 'debt fully repaid', actual !== requested && `${formatUnits(requested, decimals)} ${estimated ? 'estimated' : 'requested'}`].filter(Boolean)
  return `${verb} ${formatUnits(actual, decimals)} ${symbol}${details.length ? ' (' + details.join(', ') + ')' : ''}`
}

export function poolSettlement(pool: Address, user: Address, asset: Address, decimals: number, symbol: string,
  repay: boolean, requested: bigint, full: boolean): Settlement {
  return receipt => {
    const event = parseEventLogs({ abi: events, logs: receipt.logs }).find(e =>
      isAddressEqual(e.address, pool) && isAddressEqual(e.args.reserve, asset) && isAddressEqual(e.args.user, user) &&
      (e.eventName === 'Repay' ? repay && !e.args.useATokens && isAddressEqual(e.args.repayer, user) : !repay && isAddressEqual(e.args.to, user)))
    if (event) return filled(repay ? 'Repaid' : 'Withdrew', event.args.amount, requested, decimals, symbol, repay && (full || event.args.amount < requested), full)
  }
}

export function vaultSettlement(vault: Address, user: Address, decimals: number, symbol: string, requested: bigint,
  refund?: { adapter: Address; sent: bigint; decimals: number }): Settlement {
  return receipt => {
    const event = parseEventLogs({ abi: erc4626Abi, eventName: 'Withdraw', logs: receipt.logs })
      .find(e => isAddressEqual(e.address, vault) && isAddressEqual(e.args.receiver, user))
    if (!event) return
    let message = filled('Withdrew', event.args.assets, requested, decimals, symbol)
    if (refund) {
      const returned = transfers(receipt, vault, refund.adapter, user)
      const due = refund.sent - event.args.shares
      const units = (v: bigint) => formatUnits(v, refund.decimals)
      if (due < 0n || returned < due) return message + ' · Unexpected share balance. Check receipt.'
      message += ` · ${units(due)} unused shares returned`
      if (returned > due) message += ` · Includes historical adapter balance (+${units(returned - due)} shares)`
    }
    return message
  }
}
