/** Every parcel, colored by the value that a run gave it. */
import * as stylex from '@stylexjs/stylex'
import { keepPreviousData, useQuery } from '@tanstack/react-query'
import { useRouteContext } from '@tanstack/react-router'
import { useMemo, useState } from 'react'
import { ErrorAlert } from '../components/ErrorAlert.tsx'
import { table } from '../components/table.ts'
import { day, dollars } from '../format.ts'
import { SQFT_PER_SQM } from '../groups/labels.ts'
import { ParcelPanel } from '../map/ParcelPanel.tsx'
import { ProjectMap, useParcel, useParcels } from '../map/ProjectMap.tsx'
import { NO_COLOR } from '../map/style.ts'
import { useProject } from '../projects/editor.ts'
import { modelName } from '../runs/useRuns.ts'
import { spacing } from '../theme/tokens.stylex.ts'
import type { RunResult } from './useRun.ts'
import { bandFor, valueBands } from './valueBands.ts'

type Measure = 'total' | 'building' | 'land'

const styles = stylex.create({
  bar: { display: 'flex', flexWrap: 'wrap', gap: spacing.medium, padding: spacing.small },
})

export function ValueMap({ run }: { run: RunResult }) {
  const { trpc } = useRouteContext({ from: '__root__' })
  const { project, settings } = useProject()
  const [measure, setMeasure] = useState<Measure>('total')
  const [group, setGroup] = useState('')
  const [selected, setSelected] = useState<string | null>(null)
  const parcels = useParcels()
  const { data, error } = useQuery(
    trpc.runs.values.queryOptions(
      { projectId: project.id, runId: run.id, measure },
      { staleTime: Infinity, placeholderData: keepPreviousData },
    ),
  )
  const imperial = settings.units === 'imperial'
  const unit = imperial ? 'sq ft' : 'sq m'

  const shown = useMemo(() => {
    const byParcel = new Map<string, number>()
    if (!data || !parcels.data) return byParcel
    const { parcelIds } = parcels.data
    const place = run.settings.groups.findIndex(({ id }) => id === group)
    const by = measure !== 'total' && imperial ? SQFT_PER_SQM : 1
    data.values.forEach((value, i) => {
      if (value === null || (group && data.places[i] !== place)) return
      byParcel.set(parcelIds[i]!, value / by)
    })
    return byParcel
  }, [data, parcels.data, run, group, measure, imperial])
  const { parcelColors, legend } = useMemo(() => {
    const bands = valueBands([...shown.values()], measure === 'total' ? dollars : rate)
    const counts = new Map(bands.map((band) => [band, 0]))
    const parcelColors = new Map<string, string>()
    for (const [id, value] of shown) {
      const band = bandFor(bands, value)
      counts.set(band, counts.get(band)! + 1)
      parcelColors.set(id, band.color)
    }
    const entries = bands.map((band) => ({ ...band, count: counts.get(band)! }))
    return { parcelColors, legend: [...entries, { label: 'Not shown or no value', color: NO_COLOR }] }
  }, [shown, measure])

  return (
    <>
      <div {...stylex.props(styles.bar)}>
        <label>
          Color by{' '}
          <select value={measure} onChange={({ target }) => setMeasure(target.value as Measure)}>
            <option value="total">Value</option>
            <option value="building">Value per {unit} of building</option>
            <option value="land">Value per {unit} of land</option>
          </select>
        </label>
        <label>
          Group{' '}
          <select value={group} onChange={({ target }) => setGroup(target.value)}>
            <option value="">All</option>
            {run.groups.map(({ id, name }) => (
              <option key={id} value={id}>
                {name}
              </option>
            ))}
          </select>
        </label>
      </div>
      {error && <ErrorAlert error={error} />}
      <ProjectMap
        colors={parcelColors}
        legend={data && legend}
        selected={selected}
        onSelect={setSelected}
      />
      {selected && <Chosen run={run} parcelId={selected} />}
    </>
  )
}

const rate = (amount: number) =>
  amount < 100
    ? amount.toLocaleString(undefined, { style: 'currency', currency: 'USD' })
    : dollars(amount)

function Chosen({ run, parcelId }: { run: RunResult; parcelId: string }) {
  const { trpc } = useRouteContext({ from: '__root__' })
  const projectId = useProject().project.id
  const parcel = useParcel(parcelId)
  const found = useQuery(
    trpc.runs.parcel.queryOptions({ projectId, runId: run.id, parcelId }, { staleTime: Infinity }),
  )
  const error = parcel.error ?? found.error
  if (error) return <ErrorAlert error={error} />
  if (!parcel.data || !found.data) return null
  const { models, existing, sales } = found.data
  const group = run.groups.find(({ id }) => id === found.data.group)
  const final = models.find(({ model }) => model === group?.finalModel)
  const others = models.filter((model) => model !== final)
  return (
    <ParcelPanel
      parcel={parcel.data}
      about={[
        ['Group', group?.name ?? 'None that was valued'],
        ['Value', final ? dollars(final.value) : 'This run gave it none'],
        ['Existing value', existing === null ? 'None' : dollars(existing)],
        ...others.map(({ model, value }) => [modelName(model), dollars(value)] as const),
      ]}
    >
      {sales.length === 0 ? (
        <p>It has no sales.</p>
      ) : (
        <table aria-label="Sales of this parcel" {...stylex.props(table.table)}>
          <thead>
            <tr>
              {['Sold', 'Price', 'Price in this run'].map((name) => (
                <th key={name} scope="col" {...stylex.props(table.cell)}>
                  {name}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {sales.map(({ soldOn, price, adjustedPrice }, i) => (
              <tr key={i}>
                <td {...stylex.props(table.cell)}>{day(`${soldOn}T00:00:00Z`, 'UTC')}</td>
                <td {...stylex.props(table.cell, table.number)}>
                  {price === null ? '–' : dollars(price)}
                </td>
                <td {...stylex.props(table.cell, table.number)}>
                  {adjustedPrice === null ? 'Not used' : dollars(adjustedPrice)}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
    </ParcelPanel>
  )
}
