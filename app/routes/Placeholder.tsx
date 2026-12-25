import type { LucideIcon } from 'lucide-react'
import { ArrowUpRight } from 'lucide-react'
import { Link } from 'react-router'
import { Button } from '@/components/ui/button'
import { Card, CardDescription, CardTitle } from '@/components/ui/card'

export function Placeholder({ title, description, icon: Icon }: {
  title: string
  description: string
  icon: LucideIcon
}) {
  return (
    <Card className="items-center gap-3 border-dashed px-4 py-14 text-center shadow-none">
      <div className="rounded-xl border bg-background p-3 text-blue-600 dark:text-blue-400">
        <Icon className="size-6" />
      </div>
      <CardTitle>{title}</CardTitle>
      <CardDescription className="max-w-sm">{description}</CardDescription>
      <Button asChild variant="outline" size="sm" className="mt-2">
        <Link to="/legacy">Open legacy builder <ArrowUpRight /></Link>
      </Button>
    </Card>
  )
}
