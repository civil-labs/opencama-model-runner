import * as stylex from '@stylexjs/stylex'
import { useQuery } from '@tanstack/react-query'
import { useRouteContext } from '@tanstack/react-router'
import { OPENAVMKIT_URL, sourceUrl } from '../source.ts'
import { colors, spacing } from '../theme/tokens.stylex.ts'

const styles = stylex.create({
  footer: {
    flexShrink: 0,
    paddingBlock: spacing.small,
    paddingInline: spacing.medium,
    borderTopWidth: 1,
    borderTopStyle: 'solid',
    borderTopColor: colors.border,
    fontSize: '0.875rem',
  },
})

export function Footer() {
  const { trpc } = useRouteContext({ from: '__root__' })
  // The links work without it, so an error here isn't worth showing.
  const { data } = useQuery(trpc.about.queryOptions())
  return (
    <footer {...stylex.props(styles.footer)}>
      Source: <a href={sourceUrl(data?.version)}>Model Runner</a> (MIT),{' '}
      <a href={OPENAVMKIT_URL}>openavmkit</a> (AGPL-3.0)
    </footer>
  )
}
