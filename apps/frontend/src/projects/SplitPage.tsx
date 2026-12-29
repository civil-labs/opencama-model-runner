/** A step on the left, and what it's about, such as a map, on the right. */
import * as stylex from '@stylexjs/stylex'
import type { ReactNode } from 'react'
import { colors, spacing } from '../theme/tokens.stylex.ts'

const styles = stylex.create({
  page: {
    display: 'grid',
    gridTemplateColumns: 'minmax(34rem, 1fr) minmax(0, 1.2fr)',
    gap: spacing.medium,
    height: '100%',
  },
  step: { minWidth: 0, minHeight: 0, overflowY: 'auto', paddingInlineEnd: spacing.small },
  beside: {
    display: 'flex',
    flexDirection: 'column',
    minWidth: 0,
    minHeight: 0,
    borderWidth: 1,
    borderStyle: 'solid',
    borderColor: colors.border,
  },
})

export function SplitPage({ children, beside }: { children: ReactNode; beside: ReactNode }) {
  return (
    <div {...stylex.props(styles.page)}>
      <div {...stylex.props(styles.step)}>{children}</div>
      <div {...stylex.props(styles.beside)}>{beside}</div>
    </div>
  )
}
