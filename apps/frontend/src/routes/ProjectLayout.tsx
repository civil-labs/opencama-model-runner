/** A project: its steps down the side, and the open one beside them. */
import { steps } from '@model-runner/contracts'
import * as stylex from '@stylexjs/stylex'
import { Link, Outlet } from '@tanstack/react-router'
import { Duplicate } from '../projects/Duplicate.tsx'
import { ProjectContext, useProjectEditor } from '../projects/editor.ts'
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
  name: { margin: spacing.medium, fontWeight: 'bold', overflowWrap: 'anywhere' },
  page: {
    minWidth: 0,
    minHeight: 0,
    overflowY: 'auto',
    padding: spacing.medium,
  },
})

export function ProjectLayout({ projectId }: { projectId: string }) {
  const editor = useProjectEditor(projectId)
  const { name, acceptedSteps } = editor.project
  return (
    <div {...stylex.props(styles.grid)}>
      <nav aria-label="Steps" {...stylex.props(styles.steps)}>
        <p {...stylex.props(styles.name)}>{name}</p>
        <ol {...stylex.props(styles.list)}>
          {steps.map((step) => (
            <li key={step} {...stylex.props(styles.step)}>
              {/* The router adds aria-current="page" to the open one. */}
              <Link to="/projects/$projectId/$step" params={{ projectId, step }}>
                {({ isActive }) => (
                  <span {...stylex.props(isActive && styles.current)}>{STEPS[step].name}</span>
                )}
              </Link>
              {acceptedSteps.includes(step) && <span role="img" aria-label="Confirmed"> ✓</span>}
            </li>
          ))}
        </ol>
        <Duplicate project={editor.project} isSaved={editor.isSaved} />
      </nav>
      <div {...stylex.props(styles.page)}>
        <ProjectContext value={editor}>
          <Outlet />
        </ProjectContext>
      </div>
    </div>
  )
}
