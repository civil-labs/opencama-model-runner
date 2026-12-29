import * as stylex from '@stylexjs/stylex'
import { useMutation } from '@tanstack/react-query'
import { Link } from '@tanstack/react-router'
import { signOut } from '../api.ts'
import { colors, sizes, spacing } from '../theme/tokens.stylex.ts'
import { ErrorAlert } from './ErrorAlert.tsx'

const styles = stylex.create({
  nav: {
    display: 'flex',
    alignItems: 'center',
    justifyContent: 'space-between',
    flexShrink: 0,
    minHeight: sizes.navbarHeight,
    paddingInline: spacing.medium,
    borderBottomWidth: 1,
    borderBottomStyle: 'solid',
    borderBottomColor: colors.border,
  },
})

export function Navbar() {
  const { mutate, isPending, error } = useMutation({ mutationFn: signOut })
  return (
    <nav aria-label="Main" {...stylex.props(styles.nav)}>
      <Link to="/">Model Runner</Link>
      {error && <ErrorAlert error={error} />}
      <button type="button" disabled={isPending} onClick={() => mutate()}>
        Sign out
      </button>
    </nav>
  )
}
