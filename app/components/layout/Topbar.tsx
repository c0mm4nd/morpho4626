import { ConnectButton } from '@rainbow-me/rainbowkit'
import { Moon, Sun } from 'lucide-react'
import { useTheme } from '@/components/layout/ThemeProvider'
import { Button } from '@/components/ui/button'
import { Separator } from '@/components/ui/separator'
import { SidebarTrigger } from '@/components/ui/sidebar'
import { ChainSwitcher } from './ChainSwitcher'

export function Topbar({ title }: { title: string }) {
  const { theme, setTheme } = useTheme()
  const dark = theme === 'dark'
  return (
    <header className="sticky top-0 z-10 flex h-14 items-center gap-1 border-b bg-background px-2 sm:gap-3 sm:px-5">
      <SidebarTrigger />
      <Separator orientation="vertical" className="hidden data-[orientation=vertical]:h-4 sm:block" />
      <h1 className="sr-only font-medium sm:not-sr-only">{title}</h1>
      <div className="flex-1" />
      <ChainSwitcher />
      <Button
        variant="ghost"
        size="icon-sm"
        aria-label={dark ? 'Switch to light mode' : 'Switch to dark mode'}
        onClick={() => setTheme(dark ? 'light' : 'dark')}
      >
        {dark ? <Sun /> : <Moon />}
      </Button>
      <ConnectButton chainStatus="none" showBalance={false} accountStatus={{ smallScreen: 'avatar', largeScreen: 'address' }} />
    </header>
  )
}
