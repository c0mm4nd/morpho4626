import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { renderToStaticMarkup } from 'react-dom/server'
import { MemoryRouter, Route, Routes } from 'react-router'
import { encodeFunctionData, erc20Abi, zeroAddress } from 'viem'
import { expect, it, vi } from 'vitest'
import { TooltipProvider } from '@/components/ui/tooltip'
import { VaultDetail } from './detail'

const vault = '0x57134a64b7cd9f9eb72f8255a671f5bf2fe3e2d0'
const asset = '0xbb4CdB9CBd36B01bD1cBaEBF2De08d9173bc095c'
const adapter = '0x87c93660ECe6E68C6492EabBbBdbaafA102ae3a3'
const paraswap = '0x03b5259Bd204BfD4A616E5B79b0B786d90c6C38f'
const wallet = { address: '0x1234567890123456789012345678901234567890', chainId: 56 }
const send = vi.fn()
const read = vi.fn()
const clicks = new Map<string, () => Promise<boolean>>()

vi.mock('@/lib/vault/useVaultDetail', () => ({
  useVaultDetail: (_chain: number, address: string) => ({
    user: wallet.address, vault: address, asset: underlying, listed: false,
    assetToken: { symbol: 'WBNB', decimals: 18, address: asset, chainId: 56 },
  }),
}))
vi.mock('@/lib/tx/guarded', () => ({ useLiveQuote: () => ({}) }))
vi.mock('@/lib/merkl/hooks', () => ({ useMerklRewards: () => ({ vault: () => ({ campaigns: [], apr: 0 }) }) }))
vi.mock('@/components/vault/VaultInsights', () => ({
  useVaultFees: () => ({}), VaultHistory: () => null, VaultWithdrawals: () => null, VaultGovernance: () => null,
}))
vi.mock('@/components/layout/WalletButton', () => ({ WalletButton: () => null }))
vi.mock('@/components/ui/button', () => ({
  Button: ({ title, onClick, children }: { title?: string; onClick: () => Promise<boolean>; children: React.ReactNode }) => {
    if (title?.startsWith('Token ')) clicks.set(title, onClick)
    return <button title={title}>{children}</button>
  },
}))
vi.mock('@/lib/wagmi', async () => ({ chains: (await import('@/lib/chains')).chains, isSupportedChain: () => true }))
vi.mock('wagmi', () => ({
  useAccount: () => wallet, useConfig: () => ({}), usePublicClient: () => ({}),
  useReadContract: ({ args }: { args: string[] }) => ({ data: args[1] === spender ? allowance : 0n }),
  useReadContracts: ({ contracts }: { contracts: { args: string[] }[] }) => ({
    data: contracts.map(({ args }) => ({ result: args[1] === spender ? allowance : 0n })),
  }),
}))
vi.mock('wagmi/actions', () => ({
  getAccount: () => wallet, call: async () => ({ data: '0x' }),
  sendTransaction: (...args: unknown[]) => send(...args),
  readContract: (...args: unknown[]) => read(...args),
  getPublicClient: () => ({ waitForTransactionReceipt: async () => ({ status: 'success' }) }),
}))

let underlying: string | undefined
let allowance: bigint
let spender: string
function render(chainId: number, token: string | undefined, amount = 100n, recipient = adapter) {
  spender = recipient
  wallet.chainId = chainId
  underlying = token
  allowance = amount
  clicks.clear()
  send.mockReset()
  return renderToStaticMarkup(
    <QueryClientProvider client={new QueryClient()}>
      <TooltipProvider>
        <MemoryRouter initialEntries={[`/vaults/${chainId}/${vault}`]}>
          <Routes><Route path="/vaults/:chainId/:address" element={<VaultDetail />} /></Routes>
        </MemoryRouter>
      </TooltipProvider>
    </QueryClientProvider>,
  )
}

it('keeps BNB direct deposit and withdrawal and independently revokes WBNB and share grants to GA1', async () => {
  const html = render(56, asset)
  expect(html).toContain('Custom ERC-4626')
  expect(html).toContain('Deposit')
  expect(html).toContain('Withdraw')
  expect(html.match(/Revoke allowance/g)).toHaveLength(2)
  expect(html).not.toContain('→ vault')
  for (const token of [asset, vault]) {
    send.mockClear()
    read.mockResolvedValueOnce(100n).mockResolvedValueOnce(0n)
    expect(await clicks.get(`Token ${token} · Spender ${adapter}`)?.()).toBe(true)
    expect(send.mock.calls).toEqual([[{}, {
      chainId: 56, account: wallet.address, to: token,
      data: encodeFunctionData({ abi: erc20Abi, functionName: 'approve', args: [adapter, 0n] }),
    }]])
  }
})

it('only offers additional SDK adapters on their deployment chain', () => {
  expect(render(1, asset, 100n, paraswap).match(/Revoke allowance/g)).toHaveLength(2)
  expect(render(56, asset, 100n, paraswap)).not.toContain('Revoke allowance')
  expect(render(56, asset, 100n, vault)).not.toContain('Revoke allowance')
})

it('hides GA1 recovery without a vault asset or positive allowance and rejects unsupported Blue routes', () => {
  expect(render(56, undefined)).not.toContain('Revoke allowance')
  expect(render(56, zeroAddress)).not.toContain('Revoke allowance')
  expect(render(56, asset, 0n)).not.toContain('Revoke allowance')
  expect(render(100, asset)).toContain('Morpho is unavailable')
})
