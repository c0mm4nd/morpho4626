/**
 * First load in progress: pending (no data yet) and either fetching or paused offline. Unlike react-query's
 * `isLoading` (pending && fetching), a request paused while offline still counts, so it never reads as an
 * empty result; unlike bare `isPending`, a disabled query (idle) does not spin forever.
 */
export const isFirstLoad = (query: { isPending: boolean; fetchStatus: string }) => query.isPending && query.fetchStatus !== 'idle'
