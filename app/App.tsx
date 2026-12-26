import { lazy, type ComponentType } from 'react'
import { Navigate, Route, Routes } from 'react-router'
import { ConsoleLayout } from '@/components/layout/ConsoleLayout'

// Route-level code splitting: the leverage engine, swap client and tables load only when visited.
const page = <K extends string>(load: () => Promise<Record<K, ComponentType>>, name: K) =>
  lazy(() => load().then((module) => ({ default: module[name] })))

const Dashboard = page(() => import('@/routes/dashboard'), 'Dashboard')
const Markets = page(() => import('@/routes/markets'), 'Markets')
const MarketDetail = page(() => import('@/routes/markets/detail'), 'MarketDetail')
const Vaults = page(() => import('@/routes/vaults'), 'Vaults')
const VaultDetail = page(() => import('@/routes/vaults/detail'), 'VaultDetail')
const Leverage = page(() => import('@/routes/leverage'), 'Leverage')
const LendDetail = page(() => import('@/routes/lend/detail'), 'LendDetail')
const EarnDetail = page(() => import('@/routes/earn/detail'), 'EarnDetail')
const Settings = page(() => import('@/routes/settings'), 'Settings')

export function App() {
  return (
    <Routes>
      <Route element={<ConsoleLayout />}>
        <Route index element={<Dashboard />} />
        <Route path="vaults" element={<Vaults />} />
        <Route path="vaults/:chainId/:address" element={<VaultDetail />} />
        <Route path="markets" element={<Markets />} />
        <Route path="markets/:chainId/:marketId" element={<MarketDetail />} />
        <Route path="lend/:protocol/:chainId/*" element={<LendDetail />} />
        <Route path="earn/:protocol/:chainId/:address" element={<EarnDetail />} />
        <Route path="leverage" element={<Leverage />} />
        <Route path="settings" element={<Settings />} />
      </Route>
      <Route path="*" element={<Navigate to="/" replace />} />
    </Routes>
  )
}
