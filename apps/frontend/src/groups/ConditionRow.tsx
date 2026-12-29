import type { Condition } from '@model-runner/contracts'
import * as stylex from '@stylexjs/stylex'
import { useQuery } from '@tanstack/react-query'
import { useRouteContext } from '@tanstack/react-router'
import { useState } from 'react'
import { ErrorAlert } from '../components/ErrorAlert.tsx'
import { count } from '../format.ts'
import { useProject } from '../projects/editor.ts'
import { colors, spacing } from '../theme/tokens.stylex.ts'
import { newCondition, OPS, withOp, type Op } from './conditions.ts'
import { fieldLabel } from './labels.ts'

const styles = stylex.create({
  row: { display: 'flex', flexWrap: 'wrap', alignItems: 'start', gap: spacing.small },
  number: { width: '8rem' },
  values: { flexBasis: '100%' },
  list: {
    maxHeight: '12rem',
    overflowY: 'auto',
    marginBlock: '0.25rem',
    padding: spacing.small,
    listStyle: 'none',
    borderWidth: 1,
    borderStyle: 'solid',
    borderColor: colors.border,
  },
})

interface Props {
  condition: Condition
  onChange: (condition: Condition) => void
  /** Missing when it's the group's only one. */
  onRemove?: (() => void) | undefined
}

export function ConditionRow({ condition, onChange, onRemove }: Props) {
  const { project, settings } = useProject()
  const { fields } = project.dataset.summary
  const field = fields.find(({ name }) => name === condition.field)
  return (
    <div {...stylex.props(styles.row)}>
      <select
        aria-label="Characteristic"
        value={condition.field}
        onChange={({ target }) =>
          onChange(newCondition(fields.find(({ name }) => name === target.value)!))
        }
      >
        {fields.map((f) => (
          <option key={f.name} value={f.name}>
            {fieldLabel(f, settings.units)}
          </option>
        ))}
      </select>
      <select
        aria-label="Test"
        value={condition.op}
        onChange={({ target }) => onChange(withOp(condition, target.value as Op))}
      >
        {OPS[field?.type ?? 'text'].map(([op, words]) => (
          <option key={op} value={op}>
            {words}
          </option>
        ))}
      </select>
      {'value' in condition && (
        <input
          // The browser keeps what's being typed, such as "1.".
          key={condition.field}
          aria-label="Number"
          type="number"
          step="any"
          defaultValue={Number.isNaN(condition.value) ? '' : condition.value}
          onChange={({ target }) => onChange({ ...condition, value: target.valueAsNumber })}
          {...stylex.props(styles.number)}
        />
      )}
      {'values' in condition && field?.type === 'boolean' && (
        <select
          aria-label="Value"
          value={String(condition.values[0])}
          onChange={({ target }) => onChange({ ...condition, values: [target.value === 'true'] })}
        >
          <option value="true">Yes</option>
          <option value="false">No</option>
        </select>
      )}
      {onRemove && (
        <button type="button" onClick={onRemove}>
          Remove rule
        </button>
      )}
      {'values' in condition && field?.type === 'text' && (
        <div {...stylex.props(styles.values)}>
          <Values
            key={condition.field}
            field={condition.field}
            chosen={condition.values.map(String)}
            onChange={(values) => onChange({ ...condition, values })}
          />
        </div>
      )}
    </div>
  )
}

/** A search box helps from this many. */
const MANY = 10

function Values(props: {
  field: string
  chosen: string[]
  onChange: (values: string[]) => void
}) {
  const { field, chosen, onChange } = props
  const { trpc } = useRouteContext({ from: '__root__' })
  const datasetId = useProject().project.dataset.id
  const { data, error } = useQuery(
    trpc.properties.values.queryOptions({ datasetId, field }, { staleTime: Infinity }),
  )
  const [search, setSearch] = useState('')
  // Open for a new rule, which needs a value.
  const [open, setOpen] = useState(chosen.length === 0)
  if (error) return <ErrorAlert error={error} />
  const listed = data?.values.map(({ value, parcels }) => ({ value: String(value), parcels })) ?? []
  // A field can have more values than are listed. Chosen ones always are.
  const unlisted = chosen.filter((value) => data && !listed.some((v) => v.value === value))
  const all = [...listed, ...unlisted.map((value) => ({ value, parcels: null }))]
  const wanted = search.trim().toLowerCase()
  return (
    <details open={open} onToggle={({ currentTarget }) => setOpen(currentTarget.open)}>
      <summary>{chosen.length === 0 ? 'Choose values' : chosen.join(', ')}</summary>
      {all.length > MANY && (
        <input
          type="search"
          aria-label="Find a value"
          placeholder="Find a value"
          value={search}
          onChange={({ target }) => setSearch(target.value)}
        />
      )}
      <ul {...stylex.props(styles.list)}>
        {all
          .filter(({ value }) => value.toLowerCase().includes(wanted))
          .map(({ value, parcels }) => (
            <li key={value}>
              <label>
                <input
                  type="checkbox"
                  checked={chosen.includes(value)}
                  onChange={({ target }) =>
                    onChange(
                      target.checked ? [...chosen, value] : chosen.filter((v) => v !== value),
                    )
                  }
                />{' '}
                {value}
                {parcels !== null && ` (${count(parcels)})`}
              </label>
            </li>
          ))}
      </ul>
    </details>
  )
}
