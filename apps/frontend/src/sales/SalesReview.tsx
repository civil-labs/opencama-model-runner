/** The sales themselves, on a map and in a table, to keep or exclude. Anyone may look. */
import { saleStatuses, type SaleStatus } from '@model-runner/contracts'
import * as stylex from '@stylexjs/stylex'
import { keepPreviousData, useInfiniteQuery, useQuery } from '@tanstack/react-query'
import { useRouteContext } from '@tanstack/react-router'
import { useMemo, useState } from 'react'
import { ErrorAlert } from '../components/ErrorAlert.tsx'
import { table } from '../components/table.ts'
import { ProjectMap } from '../map/ProjectMap.tsx'
import { NO_COLOR } from '../map/style.ts'
import { useProject } from '../projects/editor.ts'
import { colors, spacing } from '../theme/tokens.stylex.ts'
import { SaleRow } from './SaleRow.tsx'
import { STATUS } from './statuses.ts'
import { useSalesInput } from './useSalesCheck.ts'

const COLORS = { used: '#257de0', flagged: '#f47230', leftOut: '#4b5563' }

const styles = stylex.create({
  filters: {
    display: 'flex',
    flexWrap: 'wrap',
    alignItems: 'center',
    gap: spacing.medium,
    padding: spacing.small,
    borderBottomWidth: 1,
    borderBottomStyle: 'solid',
    borderBottomColor: colors.border,
  },
  sales: {
    flexShrink: 0,
    height: '50%',
    overflow: 'auto',
    borderTopWidth: 1,
    borderTopStyle: 'solid',
    borderTopColor: colors.border,
    fontSize: '0.875rem',
  },
  message: { margin: spacing.small },
  table: { width: '100%' },
})

const COLUMNS = ['Sold', 'Address', 'Price', 'Codes', 'Outcome', 'Decision']

export function SalesReview() {
  const { trpc } = useRouteContext({ from: '__root__' })
  const { project, settings } = useProject()
  const { input, ready } = useSalesInput()
  // Flagged ones are what there is to review, once there are any.
  const [status, setStatus] = useState<SaleStatus | ''>('')
  /** An ID, "" for all, or "none". */
  const [group, setGroup] = useState('')
  const [parcelId, setParcelId] = useState<string | null>(null)
  const filter = {
    ...input,
    ...(status && { status }),
    ...(group && { group: group === 'none' ? null : group.slice(1) }),
  }
  const options = {
    enabled: ready,
    placeholderData: keepPreviousData,
    staleTime: Infinity,
  }
  const map = useQuery(trpc.sales.map.queryOptions(filter, options))
  const list = useInfiniteQuery(
    trpc.sales.list.infiniteQueryOptions(
      { ...filter, ...(parcelId !== null && { parcelId }) },
      { ...options, initialCursor: 0, getNextPageParam: (page) => page.next },
    ),
  )

  const sold = map.data
  const parcelColors = useMemo(() => {
    const byParcel = new Map<string, string>()
    if (!sold) return byParcel
    for (const kind of ['leftOut', 'flagged', 'used'] as const) {
      for (const id of sold[kind]) byParcel.set(id, COLORS[kind])
    }
    return byParcel
  }, [sold])
  const legend = sold && [
    { label: 'Used', color: COLORS.used, count: sold.used.length },
    { label: 'Flagged', color: COLORS.flagged, count: sold.flagged.length },
    { label: 'Left out', color: COLORS.leftOut, count: sold.leftOut.length },
    { label: 'Other parcels', color: NO_COLOR },
  ]
  const codes = new Map(project.dataset.summary.transfer_codes.map(({ id, name }) => [id, name]))
  const sales = list.data?.pages.flatMap((page) => page.sales)
  const error = map.error ?? list.error
  return (
    <>
      <div role="group" aria-label="Which sales to show" {...stylex.props(styles.filters)}>
        <label>
          Outcome{' '}
          <select
            value={status}
            onChange={({ target }) => setStatus(target.value as SaleStatus | '')}
          >
            <option value="">All</option>
            {saleStatuses.map((value) => (
              <option key={value} value={value}>
                {STATUS[value]}
              </option>
            ))}
          </select>
        </label>
        <label>
          Group{' '}
          <select value={group} onChange={({ target }) => setGroup(target.value)}>
            <option value="">All</option>
            {settings.groups.map(({ id, name }) => (
              // The mark keeps a group from being mistaken for "none".
              <option key={id} value={`:${id}`}>
                {name}
              </option>
            ))}
            <option value="none">No group</option>
          </select>
        </label>
        {parcelId !== null && (
          <button type="button" onClick={() => setParcelId(null)}>
            Show all parcels&apos; sales
          </button>
        )}
      </div>
      {error && <ErrorAlert error={error} />}
      <ProjectMap
        colors={parcelColors}
        legend={legend}
        selected={parcelId}
        onSelect={setParcelId}
      />
      <section aria-label="Sales" {...stylex.props(styles.sales)}>
        {sales?.length === 0 && (
          <p {...stylex.props(styles.message)}>
            {parcelId === null ? 'No sales are like that.' : 'This parcel has no sales like that.'}
          </p>
        )}
        {sales && sales.length > 0 && (
          <table {...stylex.props(table.table, styles.table)}>
            <thead>
              <tr>
                {COLUMNS.map((name) => (
                  <th
                    key={name}
                    scope="col"
                    {...stylex.props(
                      table.cell,
                      name === 'Price' && table.number,
                    )}
                  >
                    {name}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {sales.map((sale) => (
                <SaleRow key={sale.id} sale={sale} codes={codes} onShow={setParcelId} />
              ))}
            </tbody>
          </table>
        )}
        {list.hasNextPage && (
          <p {...stylex.props(styles.message)}>
            <button
              type="button"
              disabled={list.isFetchingNextPage}
              onClick={() => void list.fetchNextPage()}
            >
              Show more
            </button>
          </p>
        )}
      </section>
    </>
  )
}
