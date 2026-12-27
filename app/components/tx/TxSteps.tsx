import { Check, CircleDashed, CircleSlash, ExternalLink, Loader2, X } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { explorerUrl } from '@/components/data/display'
import type { StepState } from '@/lib/tx/useTxFlow'
import { cn } from '@/lib/utils'

const icons = {
  idle: <CircleDashed className="size-3.5 text-muted-foreground" />,
  pending: <Loader2 className="size-3.5 animate-spin text-primary" />,
  skipped: <CircleSlash className="size-3.5 text-muted-foreground" />,
  done: <Check className="size-3.5 text-success" />,
  error: <X className="size-3.5 text-destructive" />,
}

export function TxSteps({ steps, chainId }: { steps: StepState[]; chainId: number }) {
  if (steps.length === 0) return null
  return (
    <ol className="space-y-1 rounded-md border bg-muted/30 p-2 text-xs">
      {steps.map((step, index) => {
        if (step.revoke) return (
          <li key={index} role="alert" className="mt-2 space-y-2 break-all rounded-md border border-destructive p-2 text-destructive">
            <p>{step.label}</p>
            <Button type="button" variant="destructive" size="sm" className="w-full" onClick={step.revoke}>Clear this approval</Button>
          </li>
        )
        const url = step.hash ? explorerUrl(chainId, `tx/${step.hash}`) : undefined
        return (
          <li key={index} className="flex items-center gap-2">
            {icons[step.status]}
            <span className={cn('min-w-0 flex-1', step.status === 'skipped' && 'text-muted-foreground line-through')}>
              {step.label}
              {step.status === 'error' && step.hash && <span className="block break-all font-mono">{step.hash}</span>}
            </span>
            {step.status === 'skipped' && <span className="text-[10px] text-muted-foreground">allowance ok</span>}
            {url && <a href={url} target="_blank" rel="noreferrer" className="text-muted-foreground hover:text-foreground"><ExternalLink className="size-3" /></a>}
          </li>
        )
      })}
    </ol>
  )
}
