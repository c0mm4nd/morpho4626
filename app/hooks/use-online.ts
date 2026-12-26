import { onlineManager } from '@tanstack/react-query'
import { useSyncExternalStore } from 'react'

/** react-query's online state (requests pause while false), as a re-rendering hook. */
export function useOnline() {
  return useSyncExternalStore(onlineManager.subscribe.bind(onlineManager), () => onlineManager.isOnline())
}
