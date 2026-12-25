import { zodResolver } from '@hookform/resolvers/zod'
import { useForm } from 'react-hook-form'
import { toast } from 'sonner'
import type { z } from 'zod'
import { Button } from '@/components/ui/button'
import { Card, CardHeader, CardTitle, CardDescription, CardContent } from '@/components/ui/card'
import { Form, FormControl, FormField, FormItem, FormLabel, FormMessage } from '@/components/ui/form'
import { Input } from '@/components/ui/input'
import { readRpcUrls, rpcSettings, saveRpcUrls } from '@/lib/rpc'
import { chains } from '@/lib/wagmi'

const defaults = Object.fromEntries(chains.map(({ id }) => [`chain-${id}`, '']))

export function Settings() {
  const form = useForm<z.infer<typeof rpcSettings>>({
    resolver: zodResolver(rpcSettings),
    defaultValues: { urls: { ...defaults, ...readRpcUrls() } },
  })

  function save(settings: z.infer<typeof rpcSettings>) {
    try {
      saveRpcUrls(settings)
      // Recreate wagmi's cached clients and clear queries from the previous RPC.
      window.location.reload()
    } catch {
      toast.error('Could not save RPCs. Check browser storage permissions.')
    }
  }

  return (
    <Card className="max-w-3xl gap-4 py-5">
      <CardHeader>
        <CardTitle>Network RPCs</CardTitle>
        <CardDescription>Saved in this browser. Leave a field blank to use the default endpoint.</CardDescription>
      </CardHeader>
      <CardContent>
        <Form {...form}>
          <form onSubmit={form.handleSubmit(save)} className="space-y-3">
            {chains.map((chain) => (
              <FormField
                key={chain.id}
                control={form.control}
                name={`urls.chain-${chain.id}`}
                render={({ field }) => (
                  <FormItem className="items-center sm:grid-cols-[8rem_1fr]">
                    <FormLabel className="text-xs">{chain.name}</FormLabel>
                    <FormControl>
                      <Input {...field} value={field.value ?? ''} placeholder={chain.rpcUrls.default.http[0]}
                        className="h-8 font-mono md:text-xs" autoComplete="off" spellCheck={false} />
                    </FormControl>
                    <FormMessage className="sm:col-start-2" />
                  </FormItem>
                )}
              />
            ))}
            <div className="flex justify-end gap-2 border-t pt-4">
              <Button size="sm" type="button" variant="outline" onClick={() => form.reset({ urls: defaults })}>Reset to defaults</Button>
              <Button size="sm" type="submit">Save and reload</Button>
            </div>
          </form>
        </Form>
      </CardContent>
    </Card>
  )
}
