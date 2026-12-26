import { Moon, Sun } from 'lucide-react'
import { Fragment } from 'react'
import { Link } from 'react-router'
import { useTheme } from '@/components/layout/ThemeProvider'
import {
  Breadcrumb, BreadcrumbItem, BreadcrumbLink, BreadcrumbList, BreadcrumbPage, BreadcrumbSeparator,
} from '@/components/ui/breadcrumb'
import { Button } from '@/components/ui/button'
import { Separator } from '@/components/ui/separator'
import { SidebarTrigger } from '@/components/ui/sidebar'
import { protocols, type ProtocolId } from '@/lib/protocols/types'
import { ChainSwitcher } from './ChainSwitcher'
import { WalletButton } from './WalletButton'

const labels: Record<string, string> = {
  vaults: 'Vaults', markets: 'Markets', leverage: 'Leverage', settings: 'Settings',
}

function crumbs(path: string) {
  if (path === '/') return [{ label: 'Dashboard', to: '/' }]
  const parts = path.split('/').filter(Boolean)
  // /lend/:protocol/:chainId/…: other protocols' markets live under Markets.
  if (parts[0] === 'lend' || parts[0] === 'earn') {
    const protocol = protocols[parts[1] as ProtocolId]?.name ?? parts[1]
    const id = parts[parts.length - 1]!
    const section = parts[0] === 'lend' ? { label: 'Markets', to: '/markets' } : { label: 'Vaults', to: '/vaults' }
    return [section, { label: `${protocol} · ${id.slice(0, 6)}…${id.slice(-4)}`, to: path }]
  }
  const [section, , id] = parts
  const list = [{ label: labels[section!] ?? section!, to: `/${section}` }]
  if (id) list.push({ label: `${id.slice(0, 6)}…${id.slice(-4)}`, to: path })
  return list
}

export function Topbar({ path }: { path: string }) {
  const { theme, setTheme } = useTheme()
  const dark = theme === 'dark'
  const items = crumbs(path)
  return (
    <header className="sticky top-0 z-20 flex h-12 shrink-0 items-center gap-2 border-b bg-background/85 px-3 backdrop-blur supports-[backdrop-filter]:bg-background/70">
      <SidebarTrigger className="-ml-1" />
      <Separator orientation="vertical" className="mr-1 data-[orientation=vertical]:h-4" />
      <Breadcrumb className="min-w-0">
        <BreadcrumbList className="flex-nowrap text-xs">
          {items.map((item, index) => (
            <Fragment key={item.to}>
              {index > 0 && <BreadcrumbSeparator />}
              <BreadcrumbItem className="min-w-0">
                {index === items.length - 1
                  ? <BreadcrumbPage className="truncate font-medium">{item.label}</BreadcrumbPage>
                  : <BreadcrumbLink asChild><Link to={item.to}>{item.label}</Link></BreadcrumbLink>}
              </BreadcrumbItem>
            </Fragment>
          ))}
        </BreadcrumbList>
      </Breadcrumb>
      <div className="flex-1" />
      <ChainSwitcher />
      <Button variant="ghost" size="icon-sm" aria-label={dark ? 'Switch to light mode' : 'Switch to dark mode'} onClick={() => setTheme(dark ? 'light' : 'dark')}>
        {dark ? <Sun /> : <Moon />}
      </Button>
      <WalletButton compact />
    </header>
  )
}
