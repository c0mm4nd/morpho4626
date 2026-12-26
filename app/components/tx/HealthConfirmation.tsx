import { useState } from 'react'
import { healthAccepted, healthRisk } from '@/lib/tx/health'

export function useHealthConfirmation(health: bigint | undefined, inputs: readonly unknown[]) {
  const scope = JSON.stringify(inputs)
  const [consent, setConsent] = useState<{ scope: string; health: bigint }>()
  const { warning, error } = healthRisk(health)
  const accepted = consent?.scope === scope ? consent.health : undefined
  const ready = health != null && healthAccepted(health, accepted)
  if (consent && (!warning || !ready)) setConsent(undefined)
  return {
    ready, warning, error, accepted,
    onChange: (checked: boolean) => setConsent(checked && health != null ? { scope, health } : undefined),
  }
}

export function HealthConfirmation({ risk, disabled }: {
  risk: ReturnType<typeof useHealthConfirmation>; disabled: boolean
}) {
  if (!risk.warning) return null
  return <label className="flex items-start gap-2 rounded border border-destructive p-2 text-xs font-semibold text-destructive">
    <input type="checkbox" disabled={disabled} checked={risk.ready} onChange={e => risk.onChange(e.target.checked)} />
    Health below 1.05. A small price change could trigger liquidation. I accept this risk.
  </label>
}
