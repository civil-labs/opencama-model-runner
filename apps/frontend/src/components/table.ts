import * as stylex from '@stylexjs/stylex'
import { colors, spacing } from '../theme/tokens.stylex.ts'

/** For plain tables of figures. */
export const table = stylex.create({
  table: { borderCollapse: 'collapse' },
  cell: {
    paddingBlock: '0.25rem',
    paddingInline: spacing.small,
    textAlign: 'start',
    borderBottomWidth: 1,
    borderBottomStyle: 'solid',
    borderBottomColor: colors.border,
  },
  number: { textAlign: 'end', fontVariantNumeric: 'tabular-nums' },
})
