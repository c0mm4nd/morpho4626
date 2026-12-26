/**
 * Timestamp to accrue a market to: the reference time (latest block or wall clock), but never before the
 * market's own `lastUpdate` (a browser clock running behind the chain would make the SDK throw
 * InvalidInterestAccrual).
 */
export function accrualTimestamp(lastUpdate: bigint, reference: bigint = BigInt(Math.floor(Date.now() / 1000))) {
  return reference > lastUpdate ? reference : lastUpdate
}

type RatedMarket = { lastUpdate: bigint; getSupplyApy: (timestamp?: bigint) => number; getBorrowApy: (timestamp?: bigint) => number }

/**
 * Instantaneous APYs at a safe timestamp. The SDK's `supplyApy` / `borrowApy` getters use the browser clock
 * and throw when it is behind the market's last update; always read rates through these instead.
 */
export const supplyApyOf = (market: RatedMarket) => market.getSupplyApy(accrualTimestamp(market.lastUpdate))
export const borrowApyOf = (market: RatedMarket) => market.getBorrowApy(accrualTimestamp(market.lastUpdate))
