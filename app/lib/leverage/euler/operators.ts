import { decodeEventLog, encodeEventTopics, isAddressEqual, parseAbi, zeroAddress, type Address, type Hex, type PublicClient } from 'viem'
import type { TxStep } from '../../tx/useTxFlow'
import { abi, evc } from './route'

const operatorAbi = parseAbi([
  'event OperatorStatus(bytes19 indexed addressPrefix,address indexed operator,uint256 accountOperatorAuthorized)',
  'function setAccountOperator(address account,address operator,bool authorized)',
])

export class OperatorError extends Error {
  constructor(readonly account: Address, readonly operators: Address[]) {
    super(`External EVC operator authorization on ${account}: ${operators.join(', ')}. Revoke before continuing.`)
  }
}

// EVC registers the immutable prefix owner before the first authorization.
// An unregistered prefix at start - 1 proves there can be no earlier grants.
// Walk backwards from the quote block, including that block on every rebuild.
export async function activeOperators(client: PublicClient, account: Address, blockNumber: bigint) {
  const addressPrefix = account.slice(0, 40) as Hex
  const topics = encodeEventTopics({ abi: operatorAbi, eventName: 'OperatorStatus', args: { addressPrefix } })
  const candidates = new Set<Address>()
  try {
    let end = blockNumber
    for (let span = 64n; ; span *= 4n) {
      const start = end >= span ? end - span + 1n : 0n
      const logs = await client.request({ method: 'eth_getLogs', params: [{
        address: evc, topics, fromBlock: `0x${start.toString(16)}`, toBlock: `0x${end.toString(16)}`,
      }] })
      for (const log of logs) {
        const { args } = decodeEventLog({ abi: operatorAbi, data: log.data, topics: log.topics })
        if (!isAddressEqual(log.address, evc) || log.removed || log.blockNumber == null ||
            BigInt(log.blockNumber) < start || BigInt(log.blockNumber) > end ||
            args.addressPrefix !== addressPrefix.toLowerCase()) throw Error()
        candidates.add(args.operator)
      }
      if (!start) break
      end = start - 1n
      // If the archive cannot read this boundary (including pre-deployment
      // blocks), require one complete scan of the remaining history.
      const owner = await client.readContract({ address: evc, abi, functionName: 'getAccountOwner', args: [account], blockNumber: end })
        .catch(() => undefined)
      if (owner === zeroAddress) break
      if (!owner) span = end + 1n
    }
    const list = [...candidates]
    if (!list.length) return []
    const flags = await client.multicall({ allowFailure: false, blockNumber, contracts: list.map(operator =>
      ({ address: evc, abi, functionName: 'isAccountOperatorAuthorized', args: [account, operator] } as const)) })
    if (flags.length !== list.length || flags.some(flag => typeof flag !== 'boolean')) throw Error()
    return list.filter((_, i) => flags[i])
  } catch {
    throw new Error('Cannot confirm absence of external EVC operators. Use an RPC with historical state and complete event logs.')
  }
}

export function revokeOperator(client: PublicClient, account: Address, operator: Address): TxStep {
  return {
    kind: 'call', label: `Revoke EVC operator ${operator} for ${account}`,
    call: { address: evc, abi: operatorAbi, functionName: 'setAccountOperator', args: [account, operator, false] },
    verify: async receipt => {
      if (await client.readContract({ address: evc, abi, functionName: 'isAccountOperatorAuthorized',
        args: [account, operator], blockNumber: receipt.blockNumber })) throw new Error('Operator still authorized.')
      return `Revoked ${operator} for ${account}`
    },
  }
}
