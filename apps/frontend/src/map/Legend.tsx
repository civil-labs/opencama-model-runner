import * as stylex from '@stylexjs/stylex'
import { colors, spacing } from '../theme/tokens.stylex.ts'

export interface LegendEntry {
  label: string
  color: string
  count?: number
}

const styles = stylex.create({
  legend: {
    position: 'absolute',
    insetBlockStart: spacing.small,
    insetInlineStart: spacing.small,
    maxHeight: '50%',
    overflowY: 'auto',
    margin: 0,
    padding: spacing.small,
    listStyle: 'none',
    backgroundColor: 'white',
    borderWidth: 1,
    borderStyle: 'solid',
    borderColor: colors.border,
    fontSize: '0.875rem',
  },
  entry: { display: 'flex', alignItems: 'center', gap: spacing.small },
  swatch: { flexShrink: 0 },
})

export function Legend({ entries }: { entries: readonly LegendEntry[] }) {
  return (
    <ul aria-label="Legend" {...stylex.props(styles.legend)}>
      {entries.map(({ label, color, count }) => (
        <li key={label} {...stylex.props(styles.entry)}>
          <svg width="12" height="12" aria-hidden="true" {...stylex.props(styles.swatch)}>
            <rect width="12" height="12" fill={color} />
          </svg>
          {label}
          {count !== undefined && ` (${count.toLocaleString()})`}
        </li>
      ))}
    </ul>
  )
}
