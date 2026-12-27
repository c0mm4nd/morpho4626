import type { Address } from 'viem'
import type { Config } from 'wagmi'
import type { TxStep } from '../tx/useTxFlow'
import type { BundlerExecutionAction } from './depositFunding'
import { guardedExecution, type Execution } from './execution'
import { atomicExecution, type BatchWallet } from './atomicExecution'
import type { FluidPlan } from './fluid/route'
import { poolExecution, type PoolExecution } from './pool/execute'
import type { EulerPlan } from './euler/route'
import { signBundle } from './signBundle'

// Morpho retains its SDK action graph, typed authorizations and existing
// refresh order. The workbench never converts these into wallet batches.
type MorphoExecution = {
  protocol: 'morpho'
  config: Config
  chainId: number
  user: Address
  route: 'vault' | 'swap'
  beforeSign: () => Promise<void>
  prepare: () => Promise<TxStep[]>
  rebuild: () => Promise<BundlerExecutionAction[]>
}

export function leverageSteps(execution: MorphoExecution | PoolExecution |
  ({ protocol: 'fluid' } & Execution<FluidPlan> & BatchWallet) | ({ protocol: 'euler' } & Execution<EulerPlan>), accepted?: bigint): TxStep[] {
  if (execution.protocol === 'fluid') return atomicExecution(execution, accepted)
  if (execution.protocol === 'pool') return poolExecution(execution, accepted)
  if (execution.protocol === 'euler') return guardedExecution(execution, accepted)
  const { route, config, chainId, user, beforeSign, prepare, rebuild } = execution
  const sign: TxStep = {
    kind: 'task', wallet: true,
    label: route === 'swap' ? 'Requote swap and sign Morpho authorization' : 'Refresh state and sign Morpho authorization',
    run: async () => signBundle(config, chainId, user, await rebuild(), beforeSign),
  }
  return [{
    kind: 'task', label: route === 'swap' ? 'Requote and check the bundle' : 'Check fresh state and risk limits',
    run: async () => [...await prepare(), sign],
  }]
}
