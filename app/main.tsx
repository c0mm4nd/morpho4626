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
import './globals.css'
import '@rainbow-me/rainbowkit/styles.css'

const queryClient = new QueryClient()
const themes = { dark: darkTheme({ borderRadius: 'small' }), light: lightTheme({ borderRadius: 'small' }) }

function Console() {
  const { theme } = useTheme()
  return (
    <RainbowKitProvider theme={themes[theme]} modalSize="compact">
      <BrowserRouter>
        <App />
      </BrowserRouter>
      <Toaster theme={theme} />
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
