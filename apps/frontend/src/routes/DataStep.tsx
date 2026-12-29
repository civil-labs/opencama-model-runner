import { defaultWindowStart, type ProjectSettings } from '@model-runner/contracts'
import * as stylex from '@stylexjs/stylex'
import { useQuery } from '@tanstack/react-query'
import { useRouteContext } from '@tanstack/react-router'
import { ErrorAlert } from '../components/ErrorAlert.tsx'
import { table } from '../components/table.ts'
import { TimeZoneSelect } from '../components/TimeZoneSelect.tsx'
import { count, day, percent } from '../format.ts'
import { useProject, type Project } from '../projects/editor.ts'
import { StepFrame } from '../projects/StepFrame.tsx'
import { spacing } from '../theme/tokens.stylex.ts'

const styles = stylex.create({
  facts: {
    display: 'grid',
    gridTemplateColumns: 'max-content 1fr',
    columnGap: spacing.medium,
    rowGap: spacing.small,
    margin: 0,
  },
  fact: { margin: 0 },
  choices: { display: 'grid', justifyItems: 'start', gap: spacing.medium },
  label: { display: 'grid', gap: '0.25rem' },
})

export function DataStep() {
  const { project, settings } = useProject()
  const { counts, has_valuation, sales_since } = project.dataset.summary
  const facts = {
    'Parcels as of': day(project.dataset.legalAsOf, settings.time_zone),
    'Sales since': day(sales_since, settings.time_zone),
    Parcels: count(counts.parcels),
    Buildings: count(counts.buildings),
    Sales: count(counts.sales),
    'Existing values': has_valuation ? 'Yes' : 'No, so the Evaluate step has nothing to show',
  }
  return (
    <StepFrame step="data">
      <h2>What&apos;s in it</h2>
      <dl {...stylex.props(styles.facts)}>
        {Object.entries(facts).map(([name, value]) => [
          <dt key={name}>{name}</dt>,
          <dd key={`${name} value`} {...stylex.props(styles.fact)}>
            {value}
          </dd>,
        ])}
      </dl>
      <h2>Choices</h2>
      <Choices />
      <h2>Problems worth knowing</h2>
      <Problems dataset={project.dataset} />
      <h2>How complete each characteristic is</h2>
      <Completeness dataset={project.dataset} />
    </StepFrame>
  )
}

/** Sales go back five years from it, unless someone has chosen how far. */
export function withValuationDate(settings: ProjectSettings, date: string): ProjectSettings {
  const { sales, valuation_date } = settings
  const byDefault = sales.window_start === defaultWindowStart(valuation_date)
  return {
    ...settings,
    valuation_date: date,
    sales: byDefault ? { ...sales, window_start: defaultWindowStart(date) } : sales,
  }
}

function Choices() {
  const { project, settings, edit } = useProject()
  const definitions = project.dataset.summary.neighborhood_definitions
  return (
    <div {...stylex.props(styles.choices)}>
      <label {...stylex.props(styles.label)}>
        Units
        <select
          value={settings.units}
          onChange={({ target }) =>
            edit((s) => ({ ...s, units: target.value as ProjectSettings['units'] }))
          }
        >
          <option value="imperial">Square feet</option>
          <option value="metric">Square meters</option>
        </select>
      </label>
      <label {...stylex.props(styles.label)}>
        Time zone
        <TimeZoneSelect
          value={settings.time_zone}
          onChange={(time_zone) => edit((s) => ({ ...s, time_zone }))}
        />
      </label>
      <label {...stylex.props(styles.label)}>
        Valuation date
        {/* Taken when it's finished, since a date is often wrong halfway through typing it. */}
        <input
          key={settings.valuation_date}
          type="date"
          required
          defaultValue={settings.valuation_date}
          onBlur={({ target }) => {
            const date = target.value
            if (date === '') target.value = settings.valuation_date
            else if (date !== settings.valuation_date) edit((s) => withValuationDate(s, date))
          }}
        />
      </label>
      <label {...stylex.props(styles.label)}>
        Neighborhoods
        <select
          value={settings.neighborhoods?.definition_id ?? ''}
          onChange={({ target: { value } }) =>
            edit((s) => ({
              ...s,
              neighborhoods: value ? { source: 'legal', definition_id: value } : null,
            }))
          }
        >
          <option value="">None</option>
          {definitions.map(({ id, name }) => (
            <option key={id} value={id}>
              {name}
            </option>
          ))}
        </select>
      </label>
    </div>
  )
}

type Dataset = Project['dataset']

const problems: [keyof Dataset['summary']['problems'], string][] = [
  ['no_building_size', 'Parcels with a building of no recorded size, which get no value'],
  ['no_shape', 'Parcels with no shape, which are not on the map'],
  ['no_land_area', 'Parcels with no land area, such as condo units that share a shape'],
  ['no_neighborhood', 'Parcels with no neighborhood'],
  ['sale_without_parcel', 'Sales with no parcel, which are not used'],
  ['sale_of_retired_parcel', 'Sales of parcels that no longer exist, which are not used'],
]

function Problems({ dataset }: { dataset: Dataset }) {
  const found = problems.filter(([name]) => dataset.summary.problems[name] > 0)
  if (found.length === 0) return <p>None were found.</p>
  return (
    <ul>
      {found.map(([name, meaning]) => (
        <li key={name}>
          {meaning}: {count(dataset.summary.problems[name])}
        </li>
      ))}
    </ul>
  )
}

function Completeness({ dataset }: { dataset: Dataset }) {
  const { trpc } = useRouteContext({ from: '__root__' })
  const { data, error } = useQuery(
    trpc.properties.completeness.queryOptions(
      { datasetId: dataset.id },
      { staleTime: Infinity },
    ),
  )
  if (error) return <ErrorAlert error={error} />
  if (!data) return <p>Loading…</p>
  const fields = new Map(dataset.summary.fields.map((field) => [field.name, field]))
  return (
    <>
      <p>Building characteristics are out of the parcels and sales that have a building.</p>
      <table {...stylex.props(table.table)}>
        <thead>
          <tr>
            <th scope="col" {...stylex.props(table.cell)}>
              Characteristic
            </th>
            <th scope="col" {...stylex.props(table.cell, table.number)}>
              Parcels
            </th>
            <th scope="col" {...stylex.props(table.cell, table.number)}>
              Sales
            </th>
          </tr>
        </thead>
        <tbody>
          {data.map(({ name, parcels, sales }) => (
            <tr key={name}>
              <th scope="row" {...stylex.props(table.cell)}>
                {fields.get(name)?.label ?? name}
              </th>
              <td {...stylex.props(table.cell, table.number)}>
                {percent(parcels.has, parcels.of)}
              </td>
              <td {...stylex.props(table.cell, table.number)}>{percent(sales.has, sales.of)}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </>
  )
}
