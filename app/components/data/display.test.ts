import { expect, it } from 'vitest'
import { chains } from '@/lib/chains'
import { explorerUrl } from './display'

it('builds canonical address and transaction URLs on all 29 networks', () => {
  expect(chains).toHaveLength(29)
  for (const chain of chains) {
    const base = chain.blockExplorers!.default.url
    for (const path of ['address/0x1234', 'tx/0xabcd'] as const) {
      const url = new URL(explorerUrl(chain.id, path)!)
      expect(url.pathname, chain.name).not.toContain('//')
      expect(url.href, chain.name).toBe(base + (base.endsWith('/') ? '' : '/') + path)
    }
  }
  expect(explorerUrl(424242, 'address/0x1234')).toBeUndefined()
})
