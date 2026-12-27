import { afterEach, expect, it, vi } from 'vitest'
import { readRpcUrls, saveRpcUrls } from './rpc'

afterEach(() => {
  vi.unstubAllGlobals()
  vi.unstubAllEnvs()
})

it('persists trimmed HTTP endpoints, clears blank overrides and rejects invalid protocols', () => {
  let stored = ''
  vi.stubGlobal('localStorage', {
    getItem: () => stored,
    setItem: (_key: string, value: string) => { stored = value },
  })
  saveRpcUrls({ urls: { 'chain-1': ' https://rpc.example.test ', 'chain-10': '' } })
  expect(readRpcUrls()).toEqual({ 'chain-1': 'https://rpc.example.test' })
  expect(() => saveRpcUrls({ urls: { 'chain-1': 'file:///tmp/rpc' } })).toThrow()
  saveRpcUrls({ urls: { 'chain-1': '' } })
  expect(readRpcUrls()).toEqual({})
})

it('falls back to default endpoints when local storage is unavailable or corrupted', () => {
  vi.stubGlobal('localStorage', { getItem: () => '{' })
  expect(readRpcUrls()).toEqual({})
  vi.stubGlobal('localStorage', { getItem: () => { throw new Error('Denied') } })
  expect(readRpcUrls()).toEqual({})
})

it('queries the Morpho directory on exactly the 15 indexed networks', async () => {
  const { chains, isMorphoIndexed } = await import('./chains')
  const expected = new Set([1, 10, 130, 137, 143, 196, 480, 988, 999, 4217, 4663, 5042, 8453, 42161, 747474])
  expect(new Set(chains.map(chain => chain.id).filter(isMorphoIndexed))).toEqual(expected)
})

it('configures fallback transports (custom > public > default) for Blue markets and keeps injected wallets available without a project ID', async () => {
  vi.stubEnv('VITE_WALLETCONNECT_PROJECT_ID', '')
  vi.stubGlobal('localStorage', { getItem: () => '{"chain-1":"https://rpc.example.test"}' })
  const { hasMorpho, morphoAddresses, isReadOnlyChain } = await import('./chains')
  const { chains, config, publicRpcUrls } = await import('./wagmi')
  expect(config.connectors.map((connector) => connector.id)).toContain('injected')
  expect(config.connectors.map((connector) => connector.id)).not.toContain('walletConnect')
  for (const chain of chains) {
    if (hasMorpho(chain.id)) expect(morphoAddresses(chain.id)?.morpho).toMatch(/^0x[0-9a-fA-F]{40}$/)
    else expect(morphoAddresses(chain.id)).toBeUndefined()
    expect(publicRpcUrls[chain.id]).toMatch(/^https:\/\//)
    if (isReadOnlyChain(chain.id)) expect(hasMorpho(chain.id)).toBe(false)
    expect(chain.contracts?.multicall3?.address).toBeTruthy()
    const client = config.getClient({ chainId: chain.id })
    expect(client.transport.type).toBe('fallback')
    const urls = client.transport.transports.map((t) => t.value?.url)
    expect(urls.at(-1)).toBe(chain.rpcUrls.default.http[0])
    if (chain.id === 1) expect(urls[0]).toBe('https://rpc.example.test')
  }
})

it('reports Bundler3 / ParaswapAdapter capabilities per chain', async () => {
  const { chainCapabilities } = await import('./chains')
  expect(chainCapabilities(1)).toEqual({ leverage: true, swap: true })
  expect(chainCapabilities(143)).toEqual({ leverage: true, swap: false })
  for (const id of [5042, 4663, 196]) expect(chainCapabilities(id)).toEqual({ leverage: false, swap: false })
  expect(chainCapabilities(424242)).toEqual({ leverage: false, swap: false })
})

it('refuses to encode a Bundler3 transaction where Bundler3 is not deployed', async () => {
  await import('./chains')
  const { encodeBundlerExecutionRequest } = await import('./leverage/depositFunding')
  const { requireBundler3, encodeMorphoBundlerTransactionRequest } = await import('../../sdk/morphoBundlerOfficial.js')
  expect(() => requireBundler3(424242)).toThrow(/Morpho is unavailable/)
  const actions = [{ type: 'erc20Transfer', args: ['0x1111111111111111111111111111111111111111', '0x2222222222222222222222222222222222222222', 1n, '0x3333333333333333333333333333333333333333', false] }] as never
  for (const chainId of [5042, 4663, 196]) {
    expect(() => encodeBundlerExecutionRequest({ chainId, from: '0x2222222222222222222222222222222222222222', actions })).toThrow(/not deployed/)
    expect(() => encodeMorphoBundlerTransactionRequest({ chainId, from: '0x2222222222222222222222222222222222222222', actions })).toThrow(/not deployed/)
  }
})

it('tries browser-tested simulation endpoints before the restrictive chain defaults', async () => {
  const { config } = await import('./wagmi')
  for (const [chainId, url] of [[480, 'https://480.rpc.thirdweb.com'], [196, 'https://xlayer.drpc.org']] as const) {
    const urls = config.getClient({ chainId }).transport.transports.map(t => t.value?.url)
    expect(urls[0]).toBe(url)
    expect(urls).toHaveLength(2)
  }
})
