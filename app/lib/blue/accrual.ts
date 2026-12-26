/**
 * Timestamp to accrue a market to: the reference time (latest block or wall clock), but never before the
 * market's own `lastUpdate` (a browser clock running behind the chain would make the SDK throw
 * InvalidInterestAccrual).
 */
export function accrualTimestamp(lastUpdate: bigint, reference: bigint = BigInt(Math.floor(Date.now() / 1000))) {
  return reference > lastUpdate ? reference : lastUpdate
}
