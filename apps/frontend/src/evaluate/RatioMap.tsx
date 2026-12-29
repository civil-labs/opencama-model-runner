/** Parcels that sold, colored by how their existing value compares with the price. */
import * as stylex from '@stylexjs/stylex'
import { useQuery } from '@tanstack/react-query'
import { useRouteContext } from '@tanstack/react-router'
import { useMemo, useState } from 'react'
import { ErrorAlert } from '../components/ErrorAlert.tsx'
import { dollars } from '../format.ts'
import { ProjectMap, useParcel } from '../map/ProjectMap.tsx'
import { NO_COLOR } from '../map/style.ts'
import { useProject } from '../projects/editor.ts'
import { colors, spacing } from '../theme/tokens.stylex.ts'
import { BANDS, bandOf } from './bands.ts'

const styles = stylex.create({
  bar: { padding: spacing.small },
  parcel: {
    padding: spacing.small,
    borderTopWidth: 1,
    borderTopStyle: 'solid',
    borderTopColor: colors.border,
    fontSize: '0.875rem',
  },
  text: { margin: 0 },
})

export function RatioMap({ checkId }: { checkId: string }) {
  const { trpc } = useRouteContext({ from: '__root__' })
  const { project, settings } = useProject()
  const [group, setGroup] = useState('')
  const [selected, setSelected] = useState<string | null>(null)
  const { data, error } = useQuery(
    trpc.sales.ratios.queryOptions({ projectId: project.id, checkId }, { staleTime: Infinity }),
  )
  const shown = useMemo(() => {
    // A parcel that sold more than once has its last sale.
    const byParcel = new Map<string, number>()
    for (const sale of data ?? []) {
      if (!group || sale.group === group) byParcel.set(sale.parcelId, sale.value / sale.price)
    }
    return byParcel
  }, [data, group])
  const parcelColors = useMemo(
    () => new Map([...shown].map(([id, ratio]) => [id, bandOf(ratio).color])),
    [shown],
  )
  const parcel = useParcel(selected)
  const bands = [...shown.values()].map(bandOf)
  const legend = [
    ...BANDS.map((band) => ({ ...band, count: bands.filter((other) => other === band).length })),
    { label: 'Not in the study', color: NO_COLOR },
  ]
  const sales = data?.filter(({ parcelId }) => parcelId === selected) ?? []
  return (
    <>
      <label {...stylex.props(styles.bar)}>
        Group{' '}
        <select value={group} onChange={({ target }) => setGroup(target.value)}>
          <option value="">All</option>
          {settings.groups.map(({ id, name }) => (
            <option key={id} value={id}>
              {name}
            </option>
          ))}
        </select>
      </label>
      {error && <ErrorAlert error={error} />}
      <ProjectMap
        colors={parcelColors}
        legend={data && legend}
        selected={selected}
        onSelect={setSelected}
      />
      {parcel.data && (
        <section aria-label="Chosen parcel" {...stylex.props(styles.parcel)}>
          <strong>{parcel.data.address ?? 'No address'}</strong>
          {sales.length === 0 && (
            <p {...stylex.props(styles.text)}>No sale of it is in the study.</p>
          )}
          {sales.map(({ value, price }, i) => (
            <p key={i} {...stylex.props(styles.text)}>
              Existing value {dollars(value)}, against a price of {dollars(price)} at the valuation
              date: a ratio of {(value / price).toFixed(2)}
            </p>
          ))}
        </section>
      )}
    </>
  )
}
