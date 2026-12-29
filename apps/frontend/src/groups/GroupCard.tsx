import { MIN_SALES_TO_MODEL, type ModelGroup } from '@model-runner/contracts'
import * as stylex from '@stylexjs/stylex'
import { count } from '../format.ts'
import { useProject } from '../projects/editor.ts'
import { colors, spacing } from '../theme/tokens.stylex.ts'
import { ConditionRow } from './ConditionRow.tsx'
import { newCondition } from './conditions.ts'

const styles = stylex.create({
  card: {
    display: 'grid',
    gap: spacing.small,
    marginBlockEnd: spacing.small,
    padding: spacing.small,
    borderWidth: 1,
    borderStyle: 'solid',
    borderColor: colors.border,
  },
  row: { display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: spacing.small },
  name: { flexGrow: 1, minWidth: '8rem' },
  text: { margin: 0 },
})

export interface Counts {
  parcels: number
  improvedSales: number
  vacantSales: number
}

interface Props {
  group: ModelGroup
  /** From the last preview, if this group was in it. */
  counts: Counts | undefined
  /** How many parcels openavmkit itself put here, if it did so with these rules. */
  checkedParcels?: number | undefined
  onChange: (changes: Partial<ModelGroup>) => void
  onRemove: () => void
  /** Missing for the first one, and for the last. */
  onUp?: (() => void) | undefined
  onDown?: (() => void) | undefined
}

export function GroupCard(props: Props) {
  const { group, counts, checkedParcels, onChange, onRemove, onUp, onDown } = props
  const { fields } = useProject().project.dataset.summary
  const { conditions } = group
  const change = (index: number, ...by: ModelGroup['conditions']) =>
    onChange({ conditions: conditions.toSpliced(index, 1, ...by) })
  const warning = counts && warningFor(counts)
  return (
    <li aria-label={group.name || 'Unnamed group'} {...stylex.props(styles.card)}>
      <div {...stylex.props(styles.row)}>
        <input
          type="color"
          aria-label="Color"
          value={group.color}
          onChange={({ target }) => onChange({ color: target.value })}
        />
        <input
          aria-label="Name"
          value={group.name}
          maxLength={80}
          onChange={({ target }) => onChange({ name: target.value })}
          {...stylex.props(styles.name)}
        />
        <button type="button" disabled={!onUp} onClick={onUp} aria-label="Move up">
          ↑
        </button>
        <button type="button" disabled={!onDown} onClick={onDown} aria-label="Move down">
          ↓
        </button>
        <button type="button" onClick={onRemove}>
          Remove group
        </button>
      </div>
      {counts && <CountsLine counts={counts} />}
      {warning && <p {...stylex.props(styles.text)}>⚠ {warning}</p>}
      {counts && checkedParcels !== undefined && checkedParcels !== counts.parcels && (
        <p {...stylex.props(styles.text)}>
          ⚠ The last sales check put {count(checkedParcels)} parcels here, which is what models
          use. Please report this as a bug.
        </p>
      )}
      {conditions.length > 1 && (
        <label>
          A parcel has to match{' '}
          <select
            value={group.match}
            onChange={({ target }) => onChange({ match: target.value as ModelGroup['match'] })}
          >
            <option value="all">all of these</option>
            <option value="any">any of these</option>
          </select>
        </label>
      )}
      {conditions.map((condition, index) => (
        <ConditionRow
          key={index}
          condition={condition}
          onChange={(changed) => change(index, changed)}
          onRemove={conditions.length > 1 ? () => change(index) : undefined}
        />
      ))}
      <div {...stylex.props(styles.row)}>
        <button
          type="button"
          onClick={() => onChange({ conditions: [...conditions, newCondition(fields[0]!)] })}
        >
          Add rule
        </button>
        <label>
          <input
            type="checkbox"
            checked={group.modeled}
            onChange={({ target }) => onChange({ modeled: target.checked })}
          />{' '}
          Model this group
        </label>
      </div>
    </li>
  )
}

export function CountsLine({ counts }: { counts: Counts }) {
  const { parcels, improvedSales, vacantSales } = counts
  return (
    <p {...stylex.props(styles.text)}>
      Parcels: {count(parcels)}. Sales of improved parcels: {count(improvedSales)}, of vacant
      ones: {count(vacantSales)}.
    </p>
  )
}

function warningFor({ parcels, improvedSales }: Counts): string | null {
  if (parcels === 0) return 'No parcels are in this group.'
  if (improvedSales >= MIN_SALES_TO_MODEL) return null
  return `This group has fewer than ${MIN_SALES_TO_MODEL} usable sales of improved parcels, which is too few to model well.`
}
