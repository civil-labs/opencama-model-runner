/** Whether each group's older prices are brought to the valuation date. */
import { FEW_SALES_FOR_TIME_INDEX, type ModelGroup } from '@model-runner/contracts'
import * as stylex from '@stylexjs/stylex'
import { IndexChart, type IndexMonth } from '../charts/IndexChart.tsx'
import { count } from '../format.ts'
import { useProject } from '../projects/editor.ts'
import type { SaleCounts } from './useSaleCounts.ts'

const styles = stylex.create({
  list: { margin: 0, padding: 0, listStyle: 'none' },
  text: { marginBlock: '0.25rem' },
})

interface Props {
  counts: SaleCounts | undefined
  /** From the last check, by group. */
  index: Record<string, IndexMonth[]> | undefined
}

export function TimeAdjustment({ counts, index }: Props) {
  const { settings, edit } = useProject()
  const change = (id: string, time_adjustment: boolean) =>
    edit((s) => ({
      ...s,
      groups: s.groups.map((group) => (group.id === id ? { ...group, time_adjustment } : group)),
    }))
  if (settings.groups.length === 0) return null
  return (
    <>
      <h2>Time adjustment</h2>
      <p>
        This brings older prices to the valuation date, so that they can be compared with newer
        ones. When it&apos;s off for a group, its prices are used as they are.
      </p>
      <ul aria-label="Time adjustment" {...stylex.props(styles.list)}>
        {settings.groups.map((group) => (
          <Group
            key={group.id}
            group={group}
            used={counts && (counts.groups.find(({ id }) => id === group.id)?.counts.used ?? 0)}
            months={index?.[group.id]}
            onChange={(on) => change(group.id, on)}
          />
        ))}
      </ul>
    </>
  )
}

interface GroupProps {
  group: ModelGroup
  used: number | undefined
  months: IndexMonth[] | undefined
  onChange: (on: boolean) => void
}

function Group({ group, used, months, onChange }: GroupProps) {
  // The last check tried, and no period had enough sales.
  const none = group.time_adjustment && months?.length === 0
  const few = !none && group.time_adjustment && used !== undefined && used < FEW_SALES_FOR_TIME_INDEX
  return (
    <li>
      <label>
        <input
          type="checkbox"
          checked={group.time_adjustment}
          onChange={({ target }) => onChange(target.checked)}
        />{' '}
        {group.name}
      </label>
      {none && (
        <p {...stylex.props(styles.text)}>
          ⚠ The last check couldn&apos;t work out a price index, because this group doesn&apos;t have
          5 sales in any month, quarter or year. Its prices were used as they are.
        </p>
      )}
      {few && (
        <p {...stylex.props(styles.text)}>
          ⚠ This group has only {count(used)} {used === 1 ? 'sale' : 'sales'}, so its price index may
          be following noise, and could be off by 10% or more. Check that the index looks
          reasonable. If it doesn&apos;t, turn time adjustment off. Older sales then won&apos;t
          reflect how prices have changed since.
        </p>
      )}
      {group.time_adjustment && months && <IndexChart group={group.name} months={months} />}
    </li>
  )
}
