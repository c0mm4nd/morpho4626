import { WAD, WARNING } from '../pool/math'
import type { ActionPlan } from './guarded'

export function healthRisk(health?: bigint) {
  if (health == null || health < WAD) return { error: 'Health factor below 1.0 or unavailable.', warning: false }
  return { warning: health < WARNING }
}

export function risk<T extends ActionPlan>(plan: T) {
  const limits = healthRisk(plan.health)
  return limits.error ? { ...plan, ...limits, steps: [] } : { ...plan, ...limits }
}

// Bind consent to the displayed HF. A worse preview needs a new check, even
// when the change is within the separate 1 bp allowance for a signing refresh.
export function healthAccepted(health: bigint, accepted?: bigint) {
  const { warning, error } = healthRisk(health)
  return !error && (!warning || (accepted != null && health >= accepted))
}
