import { ConnectButton } from '@rainbow-me/rainbowkit'
import { Wallet } from 'lucide-react'
import { Button } from '@/components/ui/button'

/** RainbowKit's headless ConnectButton rendered with console-sized shadcn buttons. */
export function WalletButton({ compact = false }: { compact?: boolean }) {
  return (
    <ConnectButton.Custom>
      {({ account, chain, mounted, openAccountModal, openChainModal, openConnectModal }) => {
        if (!mounted) return <Button size="sm" disabled className="h-8 w-28" />
        if (!account) return <Button size="sm" className="h-8" onClick={openConnectModal}><Wallet /><span className={compact ? 'max-sm:sr-only' : undefined}>Connect</span></Button>
        if (chain?.unsupported) return <Button size="sm" variant="destructive" className="h-8" onClick={openChainModal}>Wrong network</Button>
        return (
          <Button size="sm" variant="outline" className="h-8 gap-2 font-mono text-xs" onClick={openAccountModal}>
            <span className="size-1.5 rounded-full bg-success" />
            {account.displayName}
          </Button>
        )
      }}
    </ConnectButton.Custom>
  )
}
