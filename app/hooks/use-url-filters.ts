import { useCallback, useMemo, useState } from 'react'
import { useSearchParams } from 'react-router'

/**
 * Filter state in the URL query string (shareable, survives reload, back/forward friendly).
 * Lists are comma-separated; numbers are plain decimals; booleans are `1`.
 */
export function useUrlFilters<K extends string>(keys: {
  lists?: readonly K[]
  numbers?: readonly K[]
  flags?: readonly K[]
  text?: readonly K[]
  /** Scope keys (e.g. the network) that neither count as an active filter nor get cleared by reset(). */
  sticky?: readonly K[]
}) {
  const [params, setParams] = useSearchParams()
  const all = useMemo(() => [...(keys.lists ?? []), ...(keys.numbers ?? []), ...(keys.flags ?? []), ...(keys.text ?? [])], [keys])

  const lists = useMemo(() => Object.fromEntries((keys.lists ?? []).map((k) => [k, params.get(k)?.split(',').filter(Boolean) ?? []])) as Record<K, string[]>, [params, keys.lists])
  const numbers = useMemo(() => Object.fromEntries((keys.numbers ?? []).map((k) => {
    // An empty or partial value (`?maxFee=`) is "no filter", not zero.
    const raw = params.get(k)?.trim()
    const n = raw ? Number(raw) : NaN
    return [k, Number.isFinite(n) ? n : undefined]
  })) as Record<K, number | undefined>, [params, keys.numbers])
  const flags = useMemo(() => Object.fromEntries((keys.flags ?? []).map((k) => [k, params.get(k) === '1'])) as Record<K, boolean>, [params, keys.flags])
  const text = useMemo(() => Object.fromEntries((keys.text ?? []).map((k) => [k, params.get(k) ?? ''])) as Record<K, string>, [params, keys.text])

  const update = useCallback((patch: Partial<Record<K, string[] | number | boolean | string | undefined>>) => {
    setParams((current) => {
      const next = new URLSearchParams(current)
      for (const [k, v] of Object.entries(patch) as [K, string[] | number | boolean | string | undefined][]) {
        if (v == null || v === false || v === '' || (Array.isArray(v) && v.length === 0)) next.delete(k)
        else next.set(k, Array.isArray(v) ? v.join(',') : v === true ? '1' : String(v))
      }
      return next
    }, { replace: true })
  }, [setParams])

  const sticky = useMemo(() => new Set<string>(keys.sticky ?? []), [keys.sticky])
  const resettable = useMemo(() => all.filter((k) => !sticky.has(k)), [all, sticky])
  // Bumped on reset so inputs holding unsent local state (a debounced search box) can remount with it.
  const [epoch, setEpoch] = useState(0)
  const reset = useCallback(() => {
    setEpoch((e) => e + 1)
    update(Object.fromEntries(resettable.map((k) => [k, undefined])) as Partial<Record<K, undefined>>)
  }, [resettable, update])
  const active = resettable.some((k) => params.has(k))

  return { lists, numbers, flags, text, update, reset, active, epoch, key: all.map((k) => `${k}=${params.get(k) ?? ''}`).join('&') }
}
