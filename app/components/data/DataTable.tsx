import {
  createPaginatedRowModel, createSortedRowModel, FlexRender, rowPaginationFeature, rowSortingFeature,
  sortFn_alphanumeric, sortFn_basic, sortFn_text, tableFeatures, useTable, createColumnHelper,
  type ColumnDef, type RowData, type SortingState,
} from '@tanstack/react-table'
import { ArrowDown, ArrowUp, ChevronLeft, ChevronRight } from 'lucide-react'
import { useEffect, useRef, type ReactNode } from 'react'
import { Button } from '@/components/ui/button'
import { Skeleton } from '@/components/ui/skeleton'
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table'
import { cn } from '@/lib/utils'

export const features = tableFeatures({
  rowSortingFeature,
  rowPaginationFeature,
  sortedRowModel: createSortedRowModel(),
  paginatedRowModel: createPaginatedRowModel(),
  sortFns: { basic: sortFn_basic, text: sortFn_text, alphanumeric: sortFn_alphanumeric },
  columnMeta: {} as { align?: 'right'; className?: string },
})

export type Features = typeof features
export type Columns<T extends RowData> = ColumnDef<Features, T, any>[]
export const columnsFor = <T extends RowData>() => createColumnHelper<Features, T>()

export function DataTable<T extends RowData>({
  columns, data, loading, initialSorting = [], pageSize = 25, onRowClick, onPage, empty = 'No results.', rowKey, resetKey,
}: {
  columns: Columns<T>
  data: T[]
  loading?: boolean
  initialSorting?: SortingState
  pageSize?: number
  onRowClick?: (row: T) => void
  onPage?: (keys: string[], sorting: SortingState) => void
  empty?: ReactNode
  rowKey?: (row: T) => string
  /** Changing this (e.g. the serialized filters) sends the table back to the first page. */
  resetKey?: string
}) {
  const table = useTable({
    features,
    columns,
    data,
    getRowId: rowKey ? (row) => rowKey(row) : undefined,
    initialState: { sorting: initialSorting, pagination: { pageIndex: 0, pageSize } },
    autoResetPageIndex: false,
  })
  // Filters live outside the table: reset paging when they change, and never stay on a page that no longer exists.
  // `table` is not referentially stable, so these effects key only on the inputs they react to.
  const lastResetKey = useRef(resetKey)
  useEffect(() => {
    if (lastResetKey.current === resetKey) return
    lastResetKey.current = resetKey
    table.setPageIndex(0)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [resetKey])
  useEffect(() => {
    if (table.state.pagination.pageIndex > 0 && table.state.pagination.pageIndex >= table.getPageCount()) table.setPageIndex(0)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [data.length])
  const rows = table.getRowModel().rows
  // Wait for the page to settle before starting optional per-row reads. Cell updates keep the same IDs.
  const page = onPage ? JSON.stringify(rows.map((row) => row.id)) : ''
  const sorting = onPage ? JSON.stringify(table.state.sorting) : ''
  useEffect(() => {
    if (!onPage) return
    const timer = setTimeout(() => onPage(JSON.parse(page), JSON.parse(sorting)), 200)
    return () => clearTimeout(timer)
  }, [page, sorting, onPage])
  const pageCount = table.getPageCount()
  const { pageIndex } = table.state.pagination

  return (
    <div className="overflow-hidden rounded-md border bg-card">
      <Table className="text-xs">
        <TableHeader className="bg-muted/40">
          {table.getHeaderGroups().map((group) => (
            <TableRow key={group.id} className="hover:bg-transparent">
              {group.headers.map((header) => {
                const meta = header.column.columnDef.meta
                const sorted = header.column.getIsSorted()
                return (
                  <TableHead key={header.id} className={cn('h-8 px-3 text-[11px] font-medium uppercase tracking-wide text-muted-foreground', meta?.align === 'right' && 'text-right', meta?.className)}>
                    {header.isPlaceholder ? null : header.column.getCanSort() ? (
                      <button
                        type="button"
                        onClick={header.column.getToggleSortingHandler()}
                        className={cn('inline-flex items-center gap-1 uppercase hover:text-foreground', meta?.align === 'right' && 'flex-row-reverse', sorted && 'text-foreground')}
                      >
                        <FlexRender header={header} />
                        {sorted === 'asc' ? <ArrowUp className="size-3" /> : sorted === 'desc' ? <ArrowDown className="size-3" /> : <span className="size-3" />}
                      </button>
                    ) : <FlexRender header={header} />}
                  </TableHead>
                )
              })}
            </TableRow>
          ))}
        </TableHeader>
        <TableBody>
          {loading && rows.length === 0 ? (
            Array.from({ length: 8 }, (_, i) => (
              <TableRow key={i} className="hover:bg-transparent">
                {columns.map((_, j) => <TableCell key={j} className="h-9 px-3"><Skeleton className="h-3.5 w-full max-w-24" /></TableCell>)}
              </TableRow>
            ))
          ) : rows.length === 0 ? (
            <TableRow className="hover:bg-transparent">
              <TableCell colSpan={columns.length} className="h-24 text-center text-muted-foreground">{empty}</TableCell>
            </TableRow>
          ) : rows.map((row) => (
            <TableRow
              key={row.id}
              onClick={onRowClick ? () => onRowClick(row.original) : undefined}
              className={cn(onRowClick && 'cursor-pointer')}
            >
              {row.getAllCells().map((cell) => {
                const meta = cell.column.columnDef.meta
                return (
                  <TableCell key={cell.id} className={cn('h-9 px-3 num', meta?.align === 'right' && 'text-right', meta?.className)}>
                    <FlexRender cell={cell} />
                  </TableCell>
                )
              })}
            </TableRow>
          ))}
        </TableBody>
      </Table>
      {pageCount > 1 && (
        <div className="flex items-center justify-between border-t px-3 py-1.5 text-xs text-muted-foreground">
          <span className="num">{data.length} rows · page {pageIndex + 1} / {pageCount}</span>
          <div className="flex gap-1">
            <Button variant="ghost" size="icon-sm" aria-label="Previous page" disabled={!table.getCanPreviousPage()} onClick={() => table.previousPage()}><ChevronLeft /></Button>
            <Button variant="ghost" size="icon-sm" aria-label="Next page" disabled={!table.getCanNextPage()} onClick={() => table.nextPage()}><ChevronRight /></Button>
          </div>
        </div>
      )}
    </div>
  )
}
