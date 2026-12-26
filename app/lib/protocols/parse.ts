import { z } from 'zod'

/**
 * Parse a list item by item: one malformed entry from a third-party API is skipped instead of failing the
 * whole chain's list. A list that is not an array at all still throws.
 */
export function parseEach<T extends z.ZodType>(schema: T, list: unknown): z.infer<T>[] {
  if (!Array.isArray(list)) throw new Error('Unexpected API response (not a list)')
  return list.flatMap((item) => {
    // A transform (e.g. viem address normalization) can throw outside Zod's validation errors.
    try {
      const parsed = schema.safeParse(item)
      return parsed.success ? [parsed.data] : []
    } catch {
      return []
    }
  })
}

export const address = z.string().regex(/^0x[0-9a-fA-F]{40}$/)
export const uint = z.string().regex(/^\d{1,78}$/)
export const numeric = z.union([z.string().trim().min(1), z.number()]).transform(Number).pipe(z.number().finite())
export const decimals = z.number().int().min(0).max(255)

export function uniqueRows<T>(items: T[], key: (item: T) => string) {
  const rows = [...new Map(items.map((item) => [key(item).toLowerCase(), item])).values()]
  return { rows, partial: rows.length !== items.length }
}

type Page = {
  data: unknown[]
  meta: { total?: number; limit?: number; offset?: number; hasMore?: boolean }
}

/** Check raw page boundaries and distinct parsed keys before applying visibility filters. */
export async function collectPages<T extends z.ZodType>(
  load: (offset: number, page: number) => Promise<Page>, schema: T,
  key: (row: z.infer<T>) => string, pageSize: number, maxPages: number,
) {
  const items: z.infer<T>[] = []
  let offset = 0
  let total: number | undefined
  let partial = false
  let complete = false
  for (let page = 1; page <= maxPages; page++) {
    const { data, meta } = await load(offset, page)
    const limit = meta.limit ?? pageSize
    if (page === 1) total = meta.total
    if (page > 1 && !data.length) partial = true
    if (total !== meta.total || (meta.offset != null && meta.offset !== offset) || limit > pageSize || data.length > limit) partial = true
    items.push(...parseEach(schema, data))
    offset += data.length
    const more = meta.hasMore ?? (total != null && offset < total)
    if (total != null && more !== (offset < total)) partial = true
    if (!more) {
      complete = true
      break
    }
    // Never jump over an unobserved range on a short nonterminal page.
    if (data.length !== limit) break
  }
  const result = uniqueRows(items, key)
  return { rows: result.rows, partial: partial || !complete || result.rows.length !== offset || (total != null && result.rows.length !== total) }
}
