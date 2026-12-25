import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import { BrowserRouter } from 'react-router'
import { ThemeProvider, useTheme } from '@/components/layout/ThemeProvider'
import { WagmiProvider } from 'wagmi'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { RainbowKitProvider, darkTheme, lightTheme } from '@rainbow-me/rainbowkit'
import { App } from './App'
import { config } from '@/lib/wagmi'
import { Toaster } from '@/components/ui/sonner'
import '@fontsource-variable/geist'
import '@fontsource-variable/geist-mono'
import './globals.css'
import '@rainbow-me/rainbowkit/styles.css'

const queryClient = new QueryClient({ defaultOptions: { queries: { refetchOnWindowFocus: false } } })
const accent = { accentColor: 'oklch(0.6 0.19 259)', accentColorForeground: 'white', borderRadius: 'small', fontStack: 'system' } as const
const themes = { dark: darkTheme(accent), light: lightTheme(accent) }

function Console() {
  const { theme } = useTheme()
  return (
    <RainbowKitProvider theme={themes[theme]} modalSize="compact">
      <BrowserRouter>
        <App />
      </BrowserRouter>
      <Toaster />
    </RainbowKitProvider>
  )
}

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <ThemeProvider>
      <WagmiProvider config={config}>
        <QueryClientProvider client={queryClient}>
          <Console />
        </QueryClientProvider>
      </WagmiProvider>
    </ThemeProvider>
  </StrictMode>,
)
