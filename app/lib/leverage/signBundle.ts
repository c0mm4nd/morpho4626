import { getAuthorizationTypedData } from '@morpho-org/blue-sdk-viem'
import type { Address } from 'viem'
import type { Config } from 'wagmi'
import { signTypedData } from 'wagmi/actions'
import type { TxStep } from '../tx/useTxFlow'
import { encodeBundlerExecutionRequest, isMorphoAuthorizationAction, type BundlerExecutionAction } from './depositFunding'

export async function signBundle(config: Config, chainId: number, account: Address,
  actions: BundlerExecutionAction[], beforeSign: () => Promise<void>): Promise<TxStep[]> {
  await beforeSign()
  let signed = false
  for (const action of actions) {
    if (!isMorphoAuthorizationAction(action) || action.args[1] != null) continue
    action.args[1] = await signTypedData(config, { account, ...getAuthorizationTypedData(action.args[0], chainId) })
    signed = true
  }
  const { request } = encodeBundlerExecutionRequest({ chainId, from: account, actions })
  return [{
    kind: 'raw', label: 'Send Bundler3 transaction', to: request.to, data: request.data, value: BigInt(request.value),
    // With standing authorization the first signature comes after the bundle simulation.
    beforeSign: signed ? undefined : beforeSign,
  }]
}
