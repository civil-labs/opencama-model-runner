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
  /** Around a table that can be wider than the page. */
  scroll: { overflowX: 'auto', fontSize: '0.875rem' },
  /** For its first column, which stays in view. */
  pinned: {
    position: 'sticky',
    insetInlineStart: 0,
    minWidth: '7rem',
    paddingInlineStart: 0,
    backgroundColor: 'white',
  },
  number: { textAlign: 'end', fontVariantNumeric: 'tabular-nums' },
})
