import { encodeAbiParameters, encodeFunctionData, parseAbi, parseAbiParameters, type Address, type Hex } from 'viem'

export const implementation = '0x63c0c19a282a1B52b07dD5a65b58948A07DAE32B'
export type Batch = { calls: { to: Address; data: Hex; value: Hex }[]; atomicRequired: boolean; from: Address; chainId: Hex }
export function batchData(calls: Batch['calls']) {
  return encodeFunctionData({ abi: parseAbi(['function execute(bytes32,bytes)']), functionName: 'execute', args: [
    ('0x01' + '00'.repeat(31)) as Hex, encodeAbiParameters(parseAbiParameters('(address,uint256,bytes)[]'),
      [calls.map(c => [c.to, BigInt(c.value), c.data] as const)]),
  ] })
}
