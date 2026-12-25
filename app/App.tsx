import { Navigate, Route, Routes } from 'react-router'
import { ConsoleLayout } from '@/components/layout/ConsoleLayout'
import { Dashboard } from '@/routes/dashboard'
import { Markets } from '@/routes/markets'
import { MarketDetail } from '@/routes/markets/detail'
import { Settings } from '@/routes/settings'
import { Leverage } from '@/routes/strategies/leverage'
import { Vaults } from '@/routes/vaults'
import { VaultDetail } from '@/routes/vaults/detail'

export function App() {
  return (
    <Routes>
      <Route element={<ConsoleLayout />}>
        <Route index element={<Dashboard />} />
        <Route path="vaults" element={<Vaults />} />
        <Route path="vaults/:chainId/:address" element={<VaultDetail />} />
        <Route path="markets" element={<Markets />} />
        <Route path="markets/:chainId/:marketId" element={<MarketDetail />} />
        <Route path="leverage" element={<Leverage />} />
        <Route path="settings" element={<Settings />} />
      </Route>
      <Route path="*" element={<Navigate to="/" replace />} />
    </Routes>
  )
}
