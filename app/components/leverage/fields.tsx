import type { ReactNode } from 'react'
import { Controller, type Control, type FieldPath, type FieldValues } from 'react-hook-form'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { Switch } from '@/components/ui/switch'
import { ToggleGroup, ToggleGroupItem } from '@/components/ui/toggle-group'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import { cn } from '@/lib/utils'

function FieldLabel({ label, hint, htmlFor }: { label: string; hint?: string; htmlFor?: string }) {
  const text = <Label htmlFor={htmlFor} className="text-[11px] font-medium uppercase tracking-wide text-muted-foreground">{label}</Label>
  if (!hint) return text
  return (
    <Tooltip>
      <TooltipTrigger asChild><span className="cursor-help underline decoration-dotted underline-offset-2">{text}</span></TooltipTrigger>
      <TooltipContent className="max-w-64">{hint}</TooltipContent>
    </Tooltip>
  )
}

export function TextField<T extends FieldValues>({
  control, name, label, hint, suffix, placeholder, action, className, mono,
}: {
  control: Control<T>
  name: FieldPath<T>
  label: string
  hint?: string
  suffix?: ReactNode
  placeholder?: string
  action?: ReactNode
  className?: string
  mono?: boolean
}) {
  return (
    <Controller
      control={control}
      name={name}
      render={({ field }) => (
        <div className={cn('space-y-1', className)}>
          <div className="flex items-center justify-between">
            <FieldLabel label={label} hint={hint} htmlFor={name} />
            {action}
          </div>
          <div className="flex items-center rounded-md border bg-background focus-within:ring-2 focus-within:ring-ring">
            <Input
              id={name}
              {...field}
              value={field.value ?? ''}
              placeholder={placeholder}
              inputMode={mono ? 'text' : 'decimal'}
              autoComplete="off"
              spellCheck={false}
              className={cn('num h-8 border-0 bg-transparent text-xs shadow-none focus-visible:ring-0 md:text-xs dark:bg-transparent', mono && 'font-mono')}
            />
            {suffix && <span className="shrink-0 pr-2.5 text-[11px] font-medium text-muted-foreground">{suffix}</span>}
          </div>
        </div>
      )}
    />
  )
}

export function SwitchField<T extends FieldValues>({ control, name, label, hint }: { control: Control<T>; name: FieldPath<T>; label: string; hint?: string }) {
  return (
    <Controller
      control={control}
      name={name}
      render={({ field }) => (
        <div className="flex items-center justify-between gap-3">
          <FieldLabel label={label} hint={hint} htmlFor={name} />
          <Switch id={name} checked={!!field.value} onCheckedChange={field.onChange} />
        </div>
      )}
    />
  )
}

export function ChoiceField<T extends FieldValues>({ control, name, label, hint, options }: {
  control: Control<T>
  name: FieldPath<T>
  label: string
  hint?: string
  options: { value: string; label: string; disabled?: boolean }[]
}) {
  return (
    <Controller
      control={control}
      name={name}
      render={({ field }) => (
        <div className="space-y-1">
          <FieldLabel label={label} hint={hint} />
          <ToggleGroup type="single" variant="outline" size="sm" className="w-full" value={field.value} onValueChange={(v) => v && field.onChange(v)}>
            {options.map((option) => (
              <ToggleGroupItem key={option.value} value={option.value} disabled={option.disabled} className="h-7 flex-1 text-[11px]">{option.label}</ToggleGroupItem>
            ))}
          </ToggleGroup>
        </div>
      )}
    />
  )
}
