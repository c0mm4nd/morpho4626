import { onlineManager } from '@tanstack/react-query'
import { Suspense, useSyncExternalStore, type CSSProperties } from 'react'
import { ChartNoAxesCombined, Landmark, LayoutDashboard, Settings, Vault } from 'lucide-react'
import { Link, Outlet, useLocation } from 'react-router'
import {
  Sidebar, SidebarContent, SidebarFooter, SidebarGroup, SidebarGroupLabel, SidebarHeader, SidebarInset, SidebarMenu,
  SidebarMenuButton, SidebarMenuItem, SidebarProvider, SidebarRail, useSidebar,
} from '@/components/ui/sidebar'
import { Alert, AlertDescription } from '@/components/ui/alert'
import { Skeleton } from '@/components/ui/skeleton'
import { Topbar } from './Topbar'

export const navigation = [
  { group: 'Overview', items: [{ label: 'Dashboard', to: '/', icon: LayoutDashboard }] },
  { group: 'Earn', items: [{ label: 'Vaults', to: '/vaults', icon: Vault }] },
  { group: 'Borrow', items: [{ label: 'Markets', to: '/markets', icon: Landmark }] },
  { group: 'Strategies', items: [{ label: 'Leverage', to: '/leverage', icon: ChartNoAxesCombined }] },
]
const footer = [{ label: 'Settings', to: '/settings', icon: Settings }]

const isActive = (to: string, path: string) => (to === '/' ? path === '/' : path === to || path.startsWith(`${to}/`))

function NavItems({ items, path }: { items: typeof footer; path: string }) {
  const { setOpenMobile } = useSidebar()
  return (
    <SidebarMenu>
      {items.map(({ label, to, icon: Icon }) => (
        <SidebarMenuItem key={to}>
          <SidebarMenuButton asChild size="sm" tooltip={label} isActive={isActive(to, path)} className="h-8">
            <Link to={to} onClick={() => setOpenMobile(false)}>
              <Icon />
              <span>{label}</span>
            </Link>
          </SidebarMenuButton>
        </SidebarMenuItem>
      ))}
    </SidebarMenu>
  )
}

function ConsoleSidebar({ path }: { path: string }) {
  return (
    <Sidebar collapsible="icon">
      <SidebarHeader className="h-12 justify-center border-b border-sidebar-border px-3 group-data-[collapsible=icon]:px-2">
        <Link to="/" className="flex items-center gap-2">
          <img src="/console.svg" className="size-6 shrink-0" alt="" />
          <span className="truncate text-sm font-semibold tracking-tight text-sidebar-accent-foreground group-data-[collapsible=icon]:hidden">
            Morpho Console
          </span>
        </Link>
      </SidebarHeader>
      <SidebarContent className="gap-0 py-1">
        {navigation.map(({ group, items }) => (
          <SidebarGroup key={group} className="py-1">
            <SidebarGroupLabel className="h-6 text-[10px] uppercase tracking-wider">{group}</SidebarGroupLabel>
            <NavItems items={items} path={path} />
          </SidebarGroup>
        ))}
      </SidebarContent>
      <SidebarFooter className="border-t border-sidebar-border">
        <NavItems items={footer} path={path} />
      </SidebarFooter>
      <SidebarRail />
    </Sidebar>
  )
}

export function ConsoleLayout() {
  const { pathname } = useLocation()
  const path = pathname.replace(/\/$/, '') || '/'
  return (
    <SidebarProvider style={{ '--sidebar-width': '12.5rem' } as CSSProperties}>
      <ConsoleSidebar path={path} />
      <SidebarInset className="min-w-0">
        <Topbar path={path} />
        <div className="mx-auto w-full max-w-[1600px] p-4 lg:p-5">
          <OfflineBanner />
          <Suspense fallback={<PageSkeleton />}><Outlet /></Suspense>
        </div>
      </SidebarInset>
    </SidebarProvider>
  )
}

function PageSkeleton() {
  return (
    <div className="space-y-4">
      <Skeleton className="h-8 w-56" />
      <Skeleton className="h-20 w-full" />
      <Skeleton className="h-96 w-full" />
    </div>
  )
}

/** Requests pause while offline (react-query's onlineManager); say so on every page instead of showing stale or empty data as final. */
function OfflineBanner() {
  const online = useSyncExternalStore(onlineManager.subscribe.bind(onlineManager), () => onlineManager.isOnline())
  if (online) return null
  return (
    <Alert variant="destructive" className="mb-4">
      <AlertDescription>You are offline. Data may be missing or out of date; loading resumes when the connection returns.</AlertDescription>
    </Alert>
  )
}
