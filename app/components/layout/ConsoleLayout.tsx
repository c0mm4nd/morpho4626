import type { CSSProperties } from 'react'
import { ArrowUpRight, ChartNoAxesCombined, History, Landmark, LayoutDashboard, Settings, Vault } from 'lucide-react'
import { Link, Outlet, useLocation } from 'react-router'
import {
  Sidebar, SidebarContent, SidebarFooter, SidebarGroup, SidebarHeader, SidebarInset, SidebarMenu,
  SidebarMenuButton, SidebarMenuItem, SidebarProvider, SidebarRail, SidebarSeparator, useSidebar,
} from '@/components/ui/sidebar'
import { Topbar } from './Topbar'

const navigation = [
  { label: 'Dashboard', to: '/', icon: LayoutDashboard },
  { label: 'Vaults', to: '/vaults', icon: Vault },
  { label: 'Markets', to: '/markets', icon: Landmark },
  { label: 'Leverage', to: '/strategies/leverage', icon: ChartNoAxesCombined },
  { label: 'Settings', to: '/settings', icon: Settings },
  { label: 'Legacy', to: '/legacy', icon: History },
]

function ConsoleSidebar({ path }: { path: string }) {
  const { setOpenMobile } = useSidebar()
  function menu(items: typeof navigation) {
    return (
      <SidebarMenu>
        {items.map(({ label, to, icon: Icon }) => (
          <SidebarMenuItem key={to}>
            <SidebarMenuButton asChild tooltip={label} isActive={to === path}>
              <Link to={to} onClick={() => setOpenMobile(false)} aria-current={to === path ? 'page' : undefined}>
                <Icon />
                <span>{label}</span>
                {to === '/legacy' && <ArrowUpRight className="ml-auto text-muted-foreground" />}
              </Link>
            </SidebarMenuButton>
          </SidebarMenuItem>
        ))}
      </SidebarMenu>
    )
  }
  return (
    <Sidebar collapsible="icon">
      <SidebarHeader className="h-14 justify-center border-b">
        <Link to="/" className="flex items-center gap-2 font-semibold" onClick={() => setOpenMobile(false)}>
          <img src="/console.svg" className="size-8" alt="" />
          <span className="whitespace-nowrap group-data-[collapsible=icon]:sr-only">Morpho Console</span>
        </Link>
      </SidebarHeader>
      <SidebarContent>
        <SidebarGroup>{menu(navigation.slice(0, 4))}</SidebarGroup>
      </SidebarContent>
      <SidebarSeparator className="mx-0" />
      <SidebarFooter>{menu(navigation.slice(4))}</SidebarFooter>
      <SidebarRail />
    </Sidebar>
  )
}

export function ConsoleLayout() {
  const { pathname } = useLocation()
  const path = pathname.replace(/\/$/, '') || '/'
  return (
    <SidebarProvider style={{ '--sidebar-width': '13rem' } as CSSProperties}>
      <ConsoleSidebar path={path} />
      <SidebarInset className="min-w-0">
        <Topbar title={navigation.find((item) => item.to === path)?.label ?? 'Console'} />
        <div className="p-4 sm:p-6"><Outlet /></div>
      </SidebarInset>
    </SidebarProvider>
  )
}
