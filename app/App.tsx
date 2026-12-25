import { lazy, Suspense } from 'react'
import { Navigate, Route, Routes } from 'react-router'
import { ConsoleLayout } from '@/components/layout/ConsoleLayout'
import { Dashboard } from '@/routes/dashboard'
import { Vaults } from '@/routes/vaults'
import { Markets } from '@/routes/markets'
import { Leverage } from '@/routes/strategies/leverage'
import { Settings } from '@/routes/settings'

const Legacy = lazy(() => import('./BundlerApp').then(({ BundlerApp }) => ({ default: BundlerApp })))

export function App() {
  return (
    <Routes>
      <Route element={<ConsoleLayout />}>
        <Route index element={<Dashboard />} />
        <Route path="vaults" element={<Vaults />} />
        <Route path="markets" element={<Markets />} />
        <Route path="strategies/leverage" element={<Leverage />} />
        <Route path="leverage" element={<Navigate to="/strategies/leverage" replace />} />
        <Route path="settings" element={<Settings />} />
      </Route>
      <Route path="legacy" element={
        <Suspense fallback={<p className="p-4">Loading builder…</p>}>
          <div className="legacy"><Legacy /></div>
        </Suspense>
      } />
      <Route path="*" element={<Navigate to="/" replace />} />
    </Routes>
  )
}
