/** A project: its steps down the side, and the open one beside them. */
import { steps } from '@model-runner/contracts'
import * as stylex from '@stylexjs/stylex'
import { Link, Outlet } from '@tanstack/react-router'
import { STEPS } from '../steps.ts'
import { colors, sizes, spacing } from '../theme/tokens.stylex.ts'

const styles = stylex.create({
  grid: {
    display: 'grid',
    gridTemplateColumns: `${sizes.stepsWidth} 1fr`,
    height: '100%',
  },
  steps: {
    overflowY: 'auto',
    borderRightWidth: 1,
    borderRightStyle: 'solid',
    borderRightColor: colors.border,
  },
  list: {
    marginBlock: spacing.medium,
    paddingInlineStart: '2.5rem',
  },
  step: { marginBlockEnd: spacing.small },
  current: { fontWeight: 'bold' },
  page: {
    minWidth: 0,
    minHeight: 0,
    overflowY: 'auto',
    padding: spacing.medium,
  },
})

export function ProjectLayout({ projectId }: { projectId: string }) {
  return (
    <div {...stylex.props(styles.grid)}>
      <nav aria-label="Steps" {...stylex.props(styles.steps)}>
        <ol {...stylex.props(styles.list)}>
          {steps.map((step) => (
            <li key={step} {...stylex.props(styles.step)}>
              {/* The router adds aria-current="page" to the open one. */}
              <Link to="/projects/$projectId/$step" params={{ projectId, step }}>
                {({ isActive }) => (
                  <span {...stylex.props(isActive && styles.current)}>{STEPS[step].name}</span>
                )}
              </Link>
            </li>
          ))}
        </ol>
      </nav>
      <div {...stylex.props(styles.page)}>
        <Outlet />
      </div>
    </div>
  )
}
