import { useQuery } from '@tanstack/react-query'
import { useAccount } from 'wagmi'
import { atomicDisabled, atomicWallet } from '../tx/atomic'

// These routes all run on Ethereum. Only Aave has a verified non-atomic alternative.
export function walletRoutes(connected: boolean, disabled: boolean, supported?: boolean) {
  const atomic = connected && !disabled && supported === true
  const partialOnly = connected && !atomic && supported != null
  return { atomic, partialOnly, aave: atomic || partialOnly, spark: atomic, fluid: atomic }
}

export function useLeverageWallet(enabled: boolean) {
  const { address, connector, isConnected } = useAccount()
  const connected = enabled && isConnected && !!address && !!connector
  const capability = useQuery({
    queryKey: ['wallet_getCapabilities', address, connector?.uid, 1],
    queryFn: async () => atomicWallet(await connector!.getProvider(), address!, 1, connector!.id),
    enabled: connected, retry: false,
  })
  const disabled = atomicDisabled(connector?.id)
  const checking = capability.isPending || capability.isFetching
  const routes = walletRoutes(connected, disabled, !checking && capability.isSuccess ? capability.data : undefined)
  const reason = !connected ? 'Connect a wallet to check which actions are available.'
    : disabled ? 'Atomic execution is disabled for this wallet this session. Check your position and any remaining approvals.'
    : capability.isPaused ? 'Reconnect to check wallet capabilities.'
    : checking ? 'Checking wallet capabilities…'
    : capability.isError ? 'Could not check wallet capabilities.'
    : routes.atomic ? '' : 'This wallet does not have atomic calls enabled.'
  return { routes, disabled, reason, retry: capability.refetch, canRetry: connected && !disabled && !checking }
}

export type LeverageWallet = ReturnType<typeof useLeverageWallet>
