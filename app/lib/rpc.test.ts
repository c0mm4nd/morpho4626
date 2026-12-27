import { readFileSync } from 'node:fs'
import { afterEach, expect, it, vi } from 'vitest'
import { createPublicClient, toHex, zeroAddress } from 'viem'
import { rpcTransport, publicRpcUrls } from './rpcTransport'
import { simulateFresh, preflightTimeout } from './tx/preflight'
import { readRpcUrls, saveRpcUrls } from './rpc'

afterEach(() => {
  vi.useRealTimers()
  vi.unstubAllGlobals()
  vi.unstubAllEnvs()
})

it('persists trimmed HTTPS endpoints, clears blank overrides and rejects invalid protocols', () => {
  let stored = ''
  vi.stubGlobal('localStorage', {
    getItem: () => stored,
    setItem: (_key: string, value: string) => { stored = value },
  })
  saveRpcUrls({ urls: { 'chain-1': ' https://rpc.example.test ', 'chain-10': '' } })
  expect(readRpcUrls()).toEqual({ 'chain-1': 'https://rpc.example.test' })
  expect(() => saveRpcUrls({ urls: { 'chain-1': 'file:///tmp/rpc' } })).toThrow()
  for (const url of ['https:/bad', 'https://', 'https://a b', 'https://user:pwd@rpc.test', 'http://rpc.test', 'http://localhost.example.org']) {
    expect(() => saveRpcUrls({ urls: { 'chain-1': url } })).toThrow()
  }
  const local = { 'chain-1': 'http://localhost:8545', 'chain-10': 'http://127.0.0.1:8545' }
  saveRpcUrls({ urls: local })
  expect(readRpcUrls()).toEqual(local)
  stored = JSON.stringify({ ...local, 'chain-1': 'http://rpc.test' })
  expect(readRpcUrls()).toEqual({ 'chain-10': local['chain-10'] })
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

it('documents a source for every public endpoint in the configured order', () => {
  const docs = readFileSync('docs/NETWORKS.md', 'utf8')
  for (const [chain, urls] of Object.entries(publicRpcUrls)) {
    const row = docs.split('\n').find(line => line.startsWith('| ') && line.includes(' ' + chain + ' | [`https://'))
    const links = row?.matchAll(/\[`(https:\/\/[^`]+)`\]\(https:\/\/[^)]+\)/g)
    expect(Array.from(links ?? [], match => match[1]), chain).toEqual(urls)
  }
  expect(publicRpcUrls[56][0]).toBe('https://bsc-rpc.publicnode.com')
  expect(publicRpcUrls[1088].at(-1)).toBe('https://andromeda.metis.io/?owner=1088')
  expect(publicRpcUrls[9745].at(-1)).toBe('https://rpc.plasma.to')
})

it('configures ordered public providers per chain after any custom RPC and keeps injected wallets available without a project ID', async () => {
  vi.stubEnv('VITE_WALLETCONNECT_PROJECT_ID', '')
  vi.stubGlobal('localStorage', { getItem: () => '{"chain-1":"https://rpc.example.test"}' })
  const { hasMorpho, morphoAddresses, isReadOnlyChain } = await import('./chains')
  const { chains, config } = await import('./wagmi')
  expect(config.connectors.map((connector) => connector.id)).toContain('injected')
  expect(config.connectors.map((connector) => connector.id)).not.toContain('walletConnect')
  for (const chain of chains) {
    if (hasMorpho(chain.id)) expect(morphoAddresses(chain.id)?.morpho).toMatch(/^0x[0-9a-fA-F]{40}$/)
    else expect(morphoAddresses(chain.id)).toBeUndefined()
    const endpoints = publicRpcUrls[chain.id]
    expect(endpoints.length).toBeGreaterThanOrEqual(2)
    expect(endpoints.length).toBeLessThanOrEqual(3)
    expect(new Set(endpoints.map(url => new URL(url).hostname)).size).toBe(endpoints.length)
    for (const url of endpoints) expect(url).toMatch(/^https:\/\//)
    if (isReadOnlyChain(chain.id)) expect(hasMorpho(chain.id)).toBe(false)
    expect(chain.contracts?.multicall3?.address).toBeTruthy()
    const client = config.getClient({ chainId: chain.id })
    expect(client.transport.type).toBe('fallback')
    const urls = client.transport.transports.map((t) => t.value?.url)
    expect(urls).toEqual(chain.id === 1 ? ['https://rpc.example.test', ...endpoints] : endpoints)
    expect(client.transport.retryCount).toBe(0)
    const budgets = urls.length === 4 ? [4000, 6000, 8000, 10000] : urls.length === 3 ? [4000, 6000, 10000] : [4000, 10000]
    expect(client.transport.transports.map(t => t.config.timeout)).toEqual(budgets)
    for (const { config } of client.transport.transports) {
      expect(config.retryCount).toBe(0)
    }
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

it('promotes a custom RPC once even with a trailing slash', () => {
  const [a, b, c] = publicRpcUrls[1]
  const client = createPublicClient({ transport: rpcTransport(1, b + '/') })
  expect(client.transport.transports.map(t => t.value?.url)).toEqual([b + '/', a, c])
})

it('splits batches at the provider limit and retries only on the next endpoint', async () => {
  const [primary, backup] = publicRpcUrls[1]
  const sizes = new Map<string, number[]>()
  vi.stubGlobal('fetch', async (url: string, init: RequestInit) => {
    const body = JSON.parse(String(init.body))
    const origin = new URL(url).origin
    sizes.set(origin, [...(sizes.get(origin) ?? []), body.length])
    if (origin === primary) return new Response(null, { status: 503 })
    return Response.json(body.map(({ id }: { id: number }) => ({ id, jsonrpc: '2.0', result: '0x1' })))
  })
  const client = createPublicClient({ transport: rpcTransport(1) })
  expect(await Promise.all(Array.from({ length: 7 }, () => client.request({ method: 'eth_chainId' })))).toEqual(Array(7).fill('0x1'))
  expect([...sizes.keys()]).toEqual([primary, backup])
  expect(sizes.get(primary)).toEqual([5, 2])
  expect(Math.max(...sizes.get(backup)!)).toBeLessThanOrEqual(3)
})

it.each([
  [[503, 1, 1], 2, 'success'],
  [[-32601, -32601, 1], 3, 'success'],
  [[-32601, -32601, -32601], 3, 'skip'],
  [[503, -32601, -32601], 3, 'failure'],
] as const)('preflights batched endpoints in order for %j', async (responses, count, outcome) => {
  const visited: string[] = []
  vi.stubGlobal('fetch', async (url: string, init: RequestInit) => {
    const code = responses[visited.length]
    visited.push(new URL(url).origin)
    if (code === 503) return new Response(null, { status: 503 })
    const body = JSON.parse(String(init.body))
    return Response.json(body.map(({ id, method }: { id: number; method: string }) => {
      const payload = method === 'eth_getBlockByNumber'
        ? { result: { number: '0x64', timestamp: toHex(Math.floor(Date.now() / 1000)) } }
        : code === 1
          ? { result: [{ number: '0x65', calls: [1, 2, 3].map(() => ({ status: '0x1', returnData: '0x', logs: [], gasUsed: '0x0' })) }] }
          : { error: { code, message: 'Method not found' } }
      return { id, jsonrpc: '2.0', ...payload }
    }).reverse())
  })
  const client = createPublicClient({ transport: rpcTransport(1) })
  const result = simulateFresh(client, zeroAddress, Array(2).fill({ to: zeroAddress, data: '0x' }))
  if (outcome === 'failure') await expect(result).rejects.toThrow('Preflight failed')
  else if (outcome === 'skip') expect(await result).toBeUndefined()
  else expect((await result)?.results).toHaveLength(2)
  expect(visited).toEqual(publicRpcUrls[1].slice(0, count))
})

it('bounds the full preflight when every response body stalls, including a custom RPC', async () => {
  vi.useFakeTimers()
  const visited = new Set<string>()
  vi.stubGlobal('fetch', async (url: string) => {
    visited.add(url)
    return new Response(new ReadableStream(), { headers: { 'Content-Type': 'application/json' } })
  })
  const client = createPublicClient({ transport: rpcTransport(1, 'https://custom.test') })
  const result = simulateFresh(client, zeroAddress, [{ to: zeroAddress, data: '0x' }])
  const failed = expect(result).rejects.toThrow('Preflight failed')
  await vi.advanceTimersByTimeAsync(4 * preflightTimeout)
  await failed
  expect(visited.size).toBe(4)
  // The independent transport deadline cleans up streams still in flight.
  await vi.advanceTimersByTimeAsync(10_000)
  expect(vi.getTimerCount()).toBe(0)
})

it('reaches a second public provider on every chain without polling or retrying the blocked first one', async () => {
  const { chains } = await import('./chains')
  for (const { id } of chains) {
    const [first, second] = publicRpcUrls[id].map(url => new URL(url).href)
    const visited: string[] = []
    vi.stubGlobal('fetch', async (url: string, init: RequestInit) => {
      visited.push(url)
      if (url === first) throw new TypeError('Blocked')
      const body = JSON.parse(String(init.body))
      const response = { jsonrpc: '2.0', id: (body[0] ?? body).id, result: toHex(id) }
      return Response.json(Array.isArray(body) ? [response] : response)
    })
    const client = createPublicClient({ transport: rpcTransport(id) })
    expect(await client.getChainId()).toBe(id)
    expect(visited).toEqual([first, second])
  }
})

it('sends single requests to custom RPCs and SwiftNodes', async () => {
  const custom = 'https://custom.test/'
  const singles: string[] = []
  const visited: string[] = []
  vi.stubGlobal('fetch', async (url: string, init: RequestInit) => {
    const body = JSON.parse(String(init.body))
    visited.push(url)
    if (!Array.isArray(body)) singles.push(url)
    if (!url.includes('swiftnodes.io')) return new Response(null, { status: 429 })
    return Response.json({ jsonrpc: '2.0', id: body.id, result: '0x1e0' })
  })
  const client = createPublicClient({ transport: rpcTransport(480, custom) })
  expect(await client.getChainId()).toBe(480)
  expect(visited).toEqual([custom, ...publicRpcUrls[480].map(url => new URL(url).href)])
  expect(singles).toEqual([custom, 'https://rpc.swiftnodes.io/rpc/worldchain'])
})

it.each([
  [undefined, 20_000],
  ['https://custom.test', 28_000],
] as const)('bounds stalled response bodies across the full read with custom %s', async (custom, budget) => {
  vi.useFakeTimers()
  const signals: AbortSignal[] = []
  vi.stubGlobal('fetch', async (_: string, init: RequestInit) => {
    signals.push(init.signal!)
    return new Response(new ReadableStream())
  })
  const client = createPublicClient({ transport: rpcTransport(1, custom) })
  const failed = expect(client.getChainId()).rejects.toThrow()
  await vi.advanceTimersByTimeAsync(budget - 50)
  expect(signals.at(-1)?.aborted).toBe(false)
  await vi.advanceTimersByTimeAsync(100)
  await failed
  expect(signals).toHaveLength(custom ? 4 : 3)
  expect(signals.every(signal => signal.aborted)).toBe(true)
  expect(vi.getTimerCount()).toBe(0)
})

it('accepts a 4.65 s response body from the second endpoint', async () => {
  vi.useFakeTimers()
  const visited: string[] = []
  vi.stubGlobal('fetch', async (url: string, init: RequestInit) => {
    visited.push(url)
    if (visited.length === 1) throw Error('blocked')
    const [{ id }] = JSON.parse(String(init.body))
    return new Response(new ReadableStream({
      start(controller) {
        setTimeout(() => {
          controller.enqueue(new TextEncoder().encode(JSON.stringify([{ id, result: '0x1' }])))
          controller.close()
        }, 4650)
      },
    }))
  })
  const client = createPublicClient({ transport: rpcTransport(1) })
  const result = client.getChainId()
  await vi.advanceTimersByTimeAsync(4700)
  expect(await result).toBe(1)
  expect(visited).toHaveLength(2)
})
