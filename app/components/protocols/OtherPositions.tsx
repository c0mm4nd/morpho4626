import { TokenIcon } from '@/components/data/icons'
import { ChainBadge } from '@/components/filters/NetworkSelect'
import { Link } from 'react-router'
import { formatUnits, isAddress, type Address } from 'viem'
import { AddressLink, chainName, HealthFactor, Section } from '@/components/data/display'
import { Button } from '@/components/ui/button'
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table'
import { healthNotice } from '@/lib/dashboard/other'
import { fmt } from '@/lib/format'
import { useOtherPositions } from '@/lib/protocols/positions'
import { protocols } from '@/lib/protocols/types'
import { ProtocolBadge } from './ProtocolBadge'

type Positions = ReturnType<typeof useOtherPositions>
export function PositionNotices({ positions }: { positions: Positions }) {
  return positions.issues.map((i) => {
    const group = positions.groups[i]!
    const kind = group.kind === 'both' ? 'positions' : group.kind
    return (
      <div key={i} className="flex flex-wrap items-center gap-2 text-xs text-warning">
        {protocols[group.protocol].name} {kind} on {chainName(group.chainId)} · {group.holdings.length ? 'Partial' : 'Unknown'} · some reads failed
        <Button size="sm" variant="outline" className="h-6 text-xs" onClick={() => positions.retry(i)}>Retry</Button>
      </div>
    )
  })
}

export function OtherPositions({ user }: { user: Address }) {
  const positions = useOtherPositions(user)
  const { groups, pending, healthPending, healthUnknown, lowest, issues } = positions
  const rows = groups.flatMap((group) => group.holdings.map((holding) => ({ group, holding })))
  return (
    <Section title="Other protocols">
      <div className="space-y-2">
        <div className="flex flex-wrap items-center gap-2 text-xs text-muted-foreground">
          <span>Lowest health factor</span>
          {healthPending ? 'Loading…' : healthUnknown ? <span className="text-warning">Unknown</span> : <HealthFactor value={lowest} />}
          {pending && <span>Loading positions…</span>}
          <span>Excluded from Morpho totals · Fluid health uses the on-chain liquidation price.</span>
        </div>
        <PositionNotices positions={positions} />
        {rows.length ? (
          <div className="overflow-hidden rounded-md border bg-card">
            <Table>
              <TableHeader><TableRow className="text-[11px]">
                <TableHead>Protocol</TableHead><TableHead>Chain</TableHead><TableHead>Pool / position</TableHead>
                <TableHead>Balances</TableHead><TableHead className="text-right">Health factor</TableHead>
              </TableRow></TableHeader>
              <TableBody className="text-xs">
                {rows.map(({ group: g, holding: h }, i) => (
                  <TableRow key={i}>
                    <TableCell><ProtocolBadge protocol={g.protocol} /></TableCell>
                    <TableCell><ChainBadge chainId={g.chainId} /></TableCell>
                    <TableCell>{isAddress(h.label) ? <AddressLink chainId={g.chainId} address={h.label} /> : h.label}
                      {h.reason && <div className="text-warning">{h.reason}</div>}
                    </TableCell>
                    <TableCell className="num">{h.balances.map((b, j) => {
                      const amount = b.amount == null ? 'Unknown' : b.amount > 0n && b.amount * 100000n < 10n ** BigInt(b.decimals)
                        ? formatUnits(b.amount, b.decimals) : fmt.amount(b.amount, b.decimals, 5)
                      const text = `${b.side} · ${amount} ${b.symbol}`
                      return <div key={j} className="flex items-center gap-1"><TokenIcon token={{ chainId: g.chainId, address: b.asset, symbol: b.symbol, logo_uri: b.logo }} />{b.href ? <Link to={b.href} className="hover:underline">{text}</Link> : text}</div>
                    })}</TableCell>
                    <TableCell className="num text-right">{g.failed || h.reason || (h.health == null && (g.incomplete || h.balances.some((b) => b.side === 'Borrowed')))
                      ? <span className="text-warning">Unknown</span> : <HealthFactor value={h.health} />}
                      <div className="text-warning">{healthNotice(g, h)}</div>
                    </TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          </div>
        ) : !pending && <p className="text-xs text-muted-foreground">{issues.length ? 'No positions confirmed · discovery incomplete.' : 'No other positions.'}</p>}
      </div>
    </Section>
  )
}
