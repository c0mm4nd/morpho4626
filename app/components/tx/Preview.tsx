import { ArrowRight } from 'lucide-react'
import type { ReactNode } from 'react'
import { cn } from '@/lib/utils'

export type PreviewRow = { label: string; before: ReactNode; after?: ReactNode; changed?: boolean; tone?: string }

export function Preview({ rows, className }: { rows: PreviewRow[]; className?: string }) {
  return (
    <dl className={cn('space-y-1 rounded-md border p-2.5 text-xs', className)}>
      {rows.map((row) => (
        <div key={row.label} className="flex items-center justify-between gap-3">
          <dt className="text-muted-foreground">{row.label}</dt>
          <dd className="num flex items-center gap-1.5 text-right">
            <span className={cn(row.changed && 'text-muted-foreground')}>{row.before}</span>
            {row.changed && row.after != null && (
              <>
                <ArrowRight className="size-3 text-muted-foreground" />
                <span className={cn('font-medium', row.tone)}>{row.after}</span>
              </>
            )}
          </dd>
        </div>
      ))}
    </dl>
  )
}
