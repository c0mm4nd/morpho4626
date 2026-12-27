import { RewardIcon } from './RewardBadge'
import { ChainIcon } from '@/components/data/icons'
import { isReadOnlyChain } from '@/lib/chains'
import { ExternalLink, Gift } from 'lucide-react'
import { useMemo } from 'react'
import type { Address } from 'viem'
import { useAccount, useConfig, useReadContracts } from 'wagmi'
import { getBytecode, readContracts } from 'wagmi/actions'
import { AddressLink, chainName, Section } from '@/components/data/display'
import { Badge } from '@/components/ui/badge'
import { TxSteps } from '@/components/tx/TxSteps'
import { Alert, AlertDescription } from '@/components/ui/alert'
import { Button } from '@/components/ui/button'
import { Skeleton } from '@/components/ui/skeleton'
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table'
import { fmt, toUsd } from '@/lib/format'
import { fetchUserRewards, MERKL_DISTRIBUTOR, merklDistributorAbi, type MerklReward } from '@/lib/merkl/api'
import { claimKey, rememberClaimed, useRememberedClaims } from '@/lib/merkl/claimed'
import { useUserRewards } from '@/lib/merkl/hooks'
import { useTxFlow, type TxStep } from '@/lib/tx/useTxFlow'

const claimable = (r: MerklReward) => (r.amount > r.claimed ? r.amount - r.claimed : 0n)

/** Merkl rewards for an account: claimable and pending per token, with a per-chain claim for the connected wallet. */
export function MerklRewards({ user }: { user: Address }) {
  const { address: connected } = useAccount()
  const rewards = useUserRewards(user)
  const byChain = useMemo(() => {
    const groups = new Map<number, MerklReward[]>()
    for (const r of rewards.data?.rows ?? []) {
      if (claimable(r) === 0n && r.pending === 0n) continue
      groups.set(r.distributionChainId, [...(groups.get(r.distributionChainId) ?? []), r])
    }
    return [...groups.entries()]
  }, [rewards.data])
  const canClaim = !!connected && connected.toLowerCase() === user.toLowerCase()

  return (
    <Section title="Rewards (Merkl)" actions={<a href={`https://app.merkl.xyz/users/${user}`} target="_blank" rel="noreferrer" className="inline-flex items-center gap-1 text-[11px] text-muted-foreground hover:text-foreground">merkl.xyz <ExternalLink className="size-3" /></a>}>
      {rewards.data?.partial && <Alert><AlertDescription>Merkl reward data is incomplete. <button className="underline" onClick={() => void rewards.refetch()}>Retry</button></AlertDescription></Alert>}
      {rewards.isPending && rewards.fetchStatus !== 'idle' ? <Skeleton className="h-16 w-full" />
        : rewards.isError ? <Alert><AlertDescription>Could not load Merkl rewards; you may have rewards to claim. Retry later or check merkl.xyz.</AlertDescription></Alert>
        : byChain.length === 0 ? <p className="rounded-md border bg-card p-3 text-xs text-muted-foreground">{rewards.data?.partial ? 'No rewards confirmed.' : 'No Merkl rewards to claim.'}</p>
        : (
          <div className="space-y-3">
            {byChain.map(([chainId, list]) => <ChainRewards key={`${user.toLowerCase()}:${chainId}`} chainId={chainId} user={user} rewards={list} canClaim={canClaim && !isReadOnlyChain(chainId)} />)}
            {!canClaim && <p className="text-[11px] text-muted-foreground">Connect this address to claim.</p>}
          </div>
        )}
    </Section>
  )
}

function ChainRewards({ chainId, user, rewards, canClaim }: { chainId: number; user: Address; rewards: MerklReward[]; canClaim: boolean }) {
  const config = useConfig()
  const flow = useTxFlow(chainId)

  // What the distributor has already paid, read on-chain: Merkl's index can lag a claim, and the API's
  // `claimed` alone would offer (and send) a claim that transfers nothing.
  const onchain = useReadContracts({
    contracts: rewards.map((r) => ({ chainId, address: MERKL_DISTRIBUTOR, abi: merklDistributorAbi, functionName: 'claimed', args: [user, r.token.address] } as const)),
    query: { enabled: rewards.length > 0, refetchInterval: (q) => (q.state.status === 'error' || q.state.data?.some((r) => r.status !== 'success') ? 20_000 : false) },
  })
  // Amounts this page has just claimed (from the confirmed receipt), so a lagging API or a failed on-chain
  // re-read cannot bring them back as claimable.
  // Confirmed claims, shared across components and reloads, keyed by chain + account + token.
  const remembered = useRememberedClaims()
  const paid = (index: number) => {
    const result = onchain.data?.[index]
    const chain = result?.status === 'success' ? (result.result as readonly [bigint, number, string])[0] : undefined
    const stored = remembered[claimKey(chainId, user, rewards[index]!.token.address)]
    const local = stored ? BigInt(stored) : undefined
    return chain != null && local != null ? (chain > local ? chain : local) : chain ?? local
  }
  /** On-chain claimed amounts not (yet) read: figures are unverified and claiming waits (loading or failed). */
  const unverified = onchain.data == null || onchain.data.some((r) => r.status !== 'success')
  const verifying = unverified && onchain.isFetching
  const claimableOf = (r: MerklReward, index: number) => {
    const done = paid(index)
    const claimedSoFar = done != null && done > r.claimed ? done : r.claimed
    return r.amount > claimedSoFar ? r.amount - claimedSoFar : 0n
  }
  const ready = rewards.filter((r, i) => claimableOf(r, i) > 0n)
  const totalUsd = rewards.reduce((sum, r, i) => sum + (toUsd(claimableOf(r, i), r.token.decimals, r.token.price ?? undefined) ?? 0), 0)

  // Proofs and cumulative amounts are fetched again right before the claim (a new root may have been
  // published), filtered against what the distributor has already paid, and paid only to the user itself.
  const claimAll = () => flow.run(steps(), { successMessage: 'Rewards claimed' })
  const steps = (): TxStep[] => [{
    kind: 'task',
    label: 'Check the Merkl distributor and fetch fresh proofs',
    run: async () => {
      const code = await getBytecode(config, { chainId, address: MERKL_DISTRIBUTOR })
      if (!code || code === '0x') throw new Error(`The Merkl distributor is not deployed on ${chainName(chainId)}; claim on merkl.xyz.`)
      const candidates = (await fetchUserRewards(user, [chainId])).filter((r) => r.distributionChainId === chainId && r.amount > r.claimed && r.proofs.length > 0)
      const claimedOnchain = await readContracts(config, {
        allowFailure: false,
        contracts: candidates.map((r) => ({ chainId, address: MERKL_DISTRIBUTOR, abi: merklDistributorAbi, functionName: 'claimed', args: [user, r.token.address] } as const)),
      })
      const fresh = candidates.filter((r, i) => r.amount > (claimedOnchain[i] as readonly [bigint, number, string])[0])
      if (!fresh.length) throw new Error('Nothing left to claim on this chain (already claimed on-chain; Merkl may take a while to reflect it).')
      return [{
        kind: 'call',
        label: `Claim ${fresh.map((r) => r.token.symbol).join(', ')}`,
        call: {
          address: MERKL_DISTRIBUTOR,
          abi: merklDistributorAbi,
          functionName: 'claimWithRecipient',
          // users[i] = recipients[i] = the connected account: overrides any recipient set on the distributor.
          args: [fresh.map(() => user), fresh.map((r) => r.token.address), fresh.map((r) => r.amount), fresh.map((r) => r.proofs), fresh.map(() => user), fresh.map(() => '0x' as const)],
        },
        // Recorded the moment the receipt confirms, so the old amounts never reappear while reads catch up.
        onConfirmed: () => rememberClaimed(fresh.map((r) => ({ key: claimKey(chainId, user, r.token.address), amount: r.amount }))),
      }]
    },
  }]

  return (
    <div className="overflow-hidden rounded-md border bg-card">
      <div className="flex items-center justify-between border-b px-3 py-2 text-xs">
        <span className="inline-flex items-center gap-1 font-medium"><ChainIcon chainId={chainId} />{chainName(chainId)}</span>
        <span className="flex items-center gap-2">
          {ready.length > 0 && <span className="num text-muted-foreground">{fmt.usd(totalUsd)} claimable{unverified ? (verifying ? ' (verifying on-chain…)' : ' (unverified: on-chain read failed)') : ''}</span>}
          {canClaim && ready.length > 0 && (
            <Button size="sm" className="h-7 text-xs" disabled={flow.running || unverified} onClick={claimAll} title={unverified ? 'Waiting to verify what was already claimed on-chain' : undefined}>
              <Gift /> {flow.running ? 'Confirm in wallet…' : 'Claim all'}
            </Button>
          )}
        </span>
      </div>
      <Table>
        <TableHeader>
          <TableRow className="text-[11px]">
            <TableHead className="h-7 px-3">Token</TableHead>
            <TableHead className="h-7 px-3 text-right">Claimable</TableHead>
            <TableHead className="h-7 px-3 text-right">Pending</TableHead>
            <TableHead className="h-7 px-3 text-right">Claimed</TableHead>
          </TableRow>
        </TableHeader>
        <TableBody className="num text-xs">
          {rewards.map((r, i) => (
            <TableRow key={r.token.address}>
              <TableCell className="px-3">
                {/* Several contracts can share a symbol (Merkl wrappers): always show which one this is. */}
                <span className="flex items-center gap-1.5">
                  <RewardIcon token={r.token} /><span className="font-sans">{r.token.symbol}</span>
                  {r.token.underlyingTokenId && <Badge variant="outline" className="h-4 px-1 text-[10px]" title="Merkl wrapper token (a different contract with the same symbol): claiming pays out the underlying token">wrapper</Badge>}
                  <AddressLink chainId={chainId} address={r.token.address} />
                </span>
              </TableCell>
              <TableCell className="px-3 text-right">
                {fmt.amount(claimableOf(r, i), r.token.decimals)}
                <span className="ml-1 text-muted-foreground">{fmt.usd(toUsd(claimableOf(r, i), r.token.decimals, r.token.price ?? undefined))}</span>
              </TableCell>
              <TableCell className="px-3 text-right text-muted-foreground" title="Earned, claimable after the next Merkl root update">{fmt.amount(r.pending, r.token.decimals)}</TableCell>
              <TableCell className="px-3 text-right text-muted-foreground">{fmt.amount(paid(i) != null && paid(i)! > r.claimed ? paid(i) : r.claimed, r.token.decimals)}</TableCell>
            </TableRow>
          ))}
        </TableBody>
      </Table>
      {flow.steps.length > 0 && <div className="border-t px-3 py-2"><TxSteps steps={flow.steps} chainId={chainId} /></div>}
    </div>
  )
}
