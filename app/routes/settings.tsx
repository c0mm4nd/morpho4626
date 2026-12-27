import { zodResolver } from '@hookform/resolvers/zod'
import { Trash2 } from 'lucide-react'
import { useState } from 'react'
import { useForm } from 'react-hook-form'
import { toast } from 'sonner'
import { isAddress, type Address } from 'viem'
import { useConfig } from 'wagmi'
import { readContracts } from 'wagmi/actions'
import { z } from 'zod'
import { AddressLink, chainName, PageHeader } from '@/components/data/display'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card'
import { Form, FormControl, FormDescription, FormField, FormItem, FormLabel, FormMessage } from '@/components/ui/form'
import { Input } from '@/components/ui/input'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select'
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table'
import { loadCustomLitePsmRoutes, persistCustomLitePsmRoutes, upsertCustomLitePsmRoute } from '@/lib/leverage/customRoutes'
import { litePsmWrapperViewAbi, SUPPORTED_LITE_PSM_ROUTES, type SupportedLitePsmRouteConfig } from '@/lib/leverage/depositFunding'
import { readRpcSettings, rpcSettings, saveRpcUrls, type RpcForm } from '@/lib/rpc'
import { chains, publicRpcUrls } from '@/lib/wagmi'

const defaults = Object.fromEntries(chains.map(({ id }) => [`chain-${id}`, '']))

function RpcSettings() {
  const [{ active, disabled }] = useState(readRpcSettings)
  const form = useForm<RpcForm>({
    resolver: zodResolver(rpcSettings(disabled)),
    defaultValues: { urls: { ...defaults, ...active, ...disabled } },
  })

  function save(settings: RpcForm) {
    try {
      saveRpcUrls(settings)
      // Recreate wagmi's cached clients and clear queries from the previous RPC.
      window.location.reload()
    } catch {
      toast.error('Could not save RPCs. Check browser storage permissions.')
    }
  }

  return (
    <Card className="gap-3 py-4">
      <CardHeader className="px-4">
        <CardTitle className="text-sm">Network RPCs</CardTitle>
        <CardDescription className="text-xs">Your RPC is tried first, followed by the public endpoints in the order shown. dRPC always comes last. Public fallbacks receive the addresses you query and the call data. Overrides are stored in this browser.</CardDescription>
        {Object.keys(disabled).length > 0 && (
          <p role="status" className="text-xs text-destructive">
            该地址因不使用 HTTPS 已停用。标记的网络当前使用公共节点。请修改地址或清空后保存，未修改的地址会保留。
          </p>
        )}
      </CardHeader>
      <CardContent className="px-4">
        <Form {...form}>
          <form onSubmit={form.handleSubmit(save)} className="space-y-2">
            {chains.map((chain) => (
              <FormField
                key={chain.id}
                control={form.control}
                name={`urls.chain-${chain.id}`}
                render={({ field }) => (
                  <FormItem className="grid-cols-[7rem_minmax(0,1fr)] items-center gap-x-3 gap-y-1">
                    <FormLabel className="text-xs">{chain.name}</FormLabel>
                    <FormControl>
                      <Input {...field} value={field.value ?? ''} placeholder="Custom HTTPS RPC (optional)"
                        className="h-8 font-mono md:text-xs" autoComplete="off" spellCheck={false} />
                    </FormControl>
                    {disabled[`chain-${chain.id}`] === field.value && (
                      <FormDescription className="col-start-2 text-xs text-destructive">
                        该地址因不使用 HTTPS 已停用
                      </FormDescription>
                    )}
                    <FormMessage className="col-start-2" />
                    <ol className="col-start-2 min-w-0 list-inside list-decimal font-mono text-[11px] text-muted-foreground">
                      {publicRpcUrls[chain.id].map(url => <li key={url} className="break-all">{url}</li>)}
                    </ol>
                  </FormItem>
                )}
              />
            ))}
            <p className="text-xs text-muted-foreground">Reset clears the form. Click Save and reload to apply the reset.</p>
            <div className="flex justify-end gap-2 border-t pt-3">
              <Button size="sm" type="button" variant="outline" onClick={() => form.reset({ urls: defaults })}>Reset</Button>
              <Button size="sm" type="submit">Save and reload</Button>
            </div>
          </form>
        </Form>
      </CardContent>
    </Card>
  )
}

const address = z.string().trim().refine((v): boolean => isAddress(v), 'Enter a valid address')
const routeSchema = z.object({ chainId: z.string(), loanToken: address, vaultAsset: address, wrapper: address })

function PsmRoutes() {
  const config = useConfig()
  const [custom, setCustom] = useState<SupportedLitePsmRouteConfig[]>(() => loadCustomLitePsmRoutes())
  const [checking, setChecking] = useState(false)
  const form = useForm<z.infer<typeof routeSchema>>({
    resolver: zodResolver(routeSchema),
    defaultValues: { chainId: String(chains[0].id), loanToken: '', vaultAsset: '', wrapper: '' },
  })

  const update = (routes: SupportedLitePsmRouteConfig[]) => {
    setCustom(routes)
    persistCustomLitePsmRoutes(routes)
  }

  async function add(values: z.infer<typeof routeSchema>) {
    const route: SupportedLitePsmRouteConfig = {
      chainId: Number(values.chainId),
      loanToken: values.loanToken as Address,
      vaultAsset: values.vaultAsset as Address,
      wrapper: values.wrapper as Address,
    }
    setChecking(true)
    try {
      // A LitePSM wrapper must expose its fees and gem conversion factor; reject anything else up front.
      await readContracts(config, {
        allowFailure: false,
        contracts: (['tin', 'tout', 'to18ConversionFactor'] as const).map((functionName) => ({
          chainId: route.chainId, address: route.wrapper, abi: litePsmWrapperViewAbi, functionName,
        })),
      })
      update(upsertCustomLitePsmRoute(custom, route))
      form.reset({ ...values, loanToken: '', vaultAsset: '', wrapper: '' })
      toast.success('PSM route added')
    } catch {
      toast.error('Wrapper does not look like a LitePSM (tin/tout/to18ConversionFactor failed).')
    } finally {
      setChecking(false)
    }
  }

  const rows = [
    ...SUPPORTED_LITE_PSM_ROUTES.map((route) => ({ route, builtIn: true })),
    ...custom.map((route) => ({ route, builtIn: false })),
  ]

  return (
    <Card className="gap-3 py-4">
      <CardHeader className="px-4">
        <CardTitle className="text-sm">LitePSM routes</CardTitle>
        <CardDescription className="text-xs">Used by the leverage workbench when a vault's asset differs from the loan token (e.g. USDC → USDS → sUSDS). Custom routes override built-ins for the same pair.</CardDescription>
      </CardHeader>
      <CardContent className="space-y-4 px-4">
        <div className="overflow-hidden rounded-md border">
          <Table className="text-xs">
            <TableHeader className="bg-muted/40">
              <TableRow>
                {['Chain', 'Loan token', 'Vault asset', 'Wrapper', ''].map((h) => <TableHead key={h} className="h-8 px-3 text-[11px] uppercase text-muted-foreground">{h}</TableHead>)}
              </TableRow>
            </TableHeader>
            <TableBody>
              {rows.map(({ route, builtIn }) => (
                <TableRow key={`${builtIn}-${route.chainId}-${route.loanToken}-${route.vaultAsset}`}>
                  <TableCell className="px-3">{chainName(route.chainId)}</TableCell>
                  <TableCell className="px-3"><AddressLink chainId={route.chainId} address={route.loanToken} /></TableCell>
                  <TableCell className="px-3"><AddressLink chainId={route.chainId} address={route.vaultAsset} /></TableCell>
                  <TableCell className="px-3"><AddressLink chainId={route.chainId} address={route.wrapper} /></TableCell>
                  <TableCell className="px-3 text-right">
                    {builtIn ? <Badge variant="outline" className="h-4 px-1 text-[10px]">built-in</Badge> : (
                      <Button variant="ghost" size="icon-sm" aria-label="Remove route" onClick={() => update(custom.filter((r) => r !== route))}><Trash2 /></Button>
                    )}
                  </TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        </div>
        <Form {...form}>
          <form onSubmit={form.handleSubmit(add)} className="grid gap-2 sm:grid-cols-2">
            <FormField control={form.control} name="chainId" render={({ field }) => (
              <FormItem>
                <FormLabel className="text-[11px] uppercase text-muted-foreground">Chain</FormLabel>
                <Select value={field.value} onValueChange={field.onChange}>
                  <FormControl><SelectTrigger size="sm" className="h-8 w-full text-xs"><SelectValue /></SelectTrigger></FormControl>
                  <SelectContent>{chains.map((c) => <SelectItem key={c.id} value={String(c.id)}>{c.name}</SelectItem>)}</SelectContent>
                </Select>
              </FormItem>
            )} />
            {(['loanToken', 'vaultAsset', 'wrapper'] as const).map((name) => (
              <FormField key={name} control={form.control} name={name} render={({ field }) => (
                <FormItem>
                  <FormLabel className="text-[11px] uppercase text-muted-foreground">{{ loanToken: 'Loan token', vaultAsset: 'Vault asset', wrapper: 'PSM wrapper' }[name]}</FormLabel>
                  <FormControl><Input {...field} placeholder="0x…" className="h-8 font-mono md:text-xs" autoComplete="off" spellCheck={false} /></FormControl>
                  <FormMessage />
                </FormItem>
              )} />
            ))}
            <div className="flex justify-end sm:col-span-2">
              <Button size="sm" type="submit" disabled={checking}>{checking ? 'Checking wrapper…' : 'Add route'}</Button>
            </div>
          </form>
        </Form>
      </CardContent>
    </Card>
  )
}

export function Settings() {
  return (
    <div className="space-y-4">
      <PageHeader title="Settings" description="Stored locally in this browser." />
      <div className="grid items-start gap-4 [&>*]:min-w-0 xl:grid-cols-2">
        <RpcSettings />
        <PsmRoutes />
      </div>
    </div>
  )
}
