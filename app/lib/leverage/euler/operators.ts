import { decodeEventLog, encodeEventTopics, isAddressEqual, isHash, parseAbi, zeroAddress, type Address, type Hex, type PublicClient, type RpcLog, type RpcTransactionReceipt } from 'viem'
import type { TxStep } from '../../tx/useTxFlow'
import { abi, evc } from './route'

const operatorAbi = parseAbi([
  'event OperatorStatus(bytes19 indexed addressPrefix,address indexed operator,uint256 accountOperatorAuthorized)',
  'function setAccountOperator(address account,address operator,bool authorized)',
])

function identity(log: RpcLog) {
  if (log.removed || !log.blockHash || !isHash(log.blockHash) || !log.transactionHash ||
      !isHash(log.transactionHash) || log.logIndex == null || !/^0x[0-9a-f]+$/i.test(log.logIndex)) throw Error()
  return { index: BigInt(log.logIndex), id: JSON.stringify([log.blockHash, log.transactionHash, log.topics, log.data]).toLowerCase() }
}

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
  // Inspect the gaps on both sides of returned blocks. Even a provider
  // silently returning just the last match must report an earlier grant
  // when asked for the preceding gap. Check same-block events via receipts.
  let requests = 0
  async function scan(start: bigint, end: bigint): Promise<void> {
    if (end < start) return
    if (++requests > 512) throw Error()
    async function split() {
      if (start === end) throw Error()
      const mid = (start + end) / 2n
      await scan(start, mid)
      await scan(mid + 1n, end)
    }
    const logs = await client.request({ method: 'eth_getLogs', params: [{
      address: evc, topics, fromBlock: `0x${start.toString(16)}`, toBlock: `0x${end.toString(16)}`,
    }] }).catch(error => {
      if (error?.code === -32005 || /range|limit|too many|too large|maximum|more than|exceed|archive/i.test(String(error))) return null
      throw error
    })
    if (logs === null || logs?.length >= 1000) return split()
    if (!Array.isArray(logs) || Object.keys(logs).length !== logs.length) throw Error()
    const blocks = new Map<bigint, Map<bigint, string>>()
    for (const log of logs) {
      if (!isAddressEqual(log.address, evc) || log.removed || log.blockNumber == null) throw Error()
      const block = BigInt(log.blockNumber)
      const { args } = decodeEventLog({ abi: operatorAbi, data: log.data, topics: log.topics })
      if (block < start || block > end || args.addressPrefix !== addressPrefix.toLowerCase()) throw Error()
      const expected = blocks.get(block) ?? new Map<bigint, string>()
      const { index, id } = identity(log)
      if (expected.has(index)) throw Error()
      expected.set(index, id)
      blocks.set(block, expected)
    }
    if (!blocks.size) return
    let cursor = start
    for (const block of [...blocks.keys()].sort((a, b) => Number(a - b))) {
      await scan(cursor, block - 1n)
      cursor = block + 1n
      const receipts = await client.request<{ Method: 'eth_getBlockReceipts'; Parameters: [Hex]; ReturnType: RpcTransactionReceipt[] }>({ method: 'eth_getBlockReceipts', params: [`0x${block.toString(16)}`] })
      const matches = receipts.flatMap(r => r.logs).filter(l => isAddressEqual(l.address, evc) &&
        l.topics[0] === topics[0] && l.topics[1]?.toLowerCase() === String(topics[1]).toLowerCase())
      const expected = blocks.get(block)!
      if (matches.length !== expected.size) throw Error()
      for (const log of matches) {
        if (log.removed || log.blockNumber == null || BigInt(log.blockNumber) !== block) throw Error()
        const { index, id } = identity(log)
        if (expected.get(index) !== id) throw Error()
        expected.delete(index)
        candidates.add(decodeEventLog({ abi: operatorAbi, data: log.data, topics: log.topics }).args.operator)
      }
    }
    await scan(cursor, end)
  }
  try {
    let end = blockNumber
    for (let span = 64n; ; span *= 4n) {
      const start = end >= span ? end - span + 1n : 0n
      await scan(start, end)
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
  } catch (cause) {
    throw new Error('Cannot confirm absence of external EVC operators. Use an RPC with historical state and complete event logs.', { cause })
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
