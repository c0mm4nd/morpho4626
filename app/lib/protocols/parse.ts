import { z } from 'zod'

/**
 * Parse a list item by item: one malformed entry from a third-party API is skipped instead of failing the
 * whole chain's list. A list that is not an array at all still throws.
 */
export function parseEach<T extends z.ZodType>(schema: T, list: unknown): z.infer<T>[] {
  if (!Array.isArray(list)) throw new Error('Unexpected API response (not a list)')
  return list.flatMap((item) => {
    const parsed = schema.safeParse(item)
    return parsed.success ? [parsed.data] : []
  })
}

export const address = z.string().regex(/^0x[0-9a-fA-F]{40}$/)
export const uint = z.string().regex(/^\d+$/)
export const numeric = z.union([z.string().trim().min(1), z.number()]).transform(Number).pipe(z.number().finite())
export const decimals = z.number().int().min(0).max(255)
