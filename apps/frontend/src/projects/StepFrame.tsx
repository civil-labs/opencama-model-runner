/** What every step has: what it's for, its controls, and the button that accepts it. */
import type { Step } from '@model-runner/contracts'
import * as stylex from '@stylexjs/stylex'
import type { ReactNode } from 'react'
import { ErrorAlert } from '../components/ErrorAlert.tsx'
import { STEPS } from '../steps.ts'
import { colors, spacing } from '../theme/tokens.stylex.ts'
import { useProject } from './editor.ts'

const styles = stylex.create({
  controls: { borderWidth: 0, margin: 0, padding: 0, minWidth: 0 },
  end: {
    display: 'flex',
    alignItems: 'center',
    flexWrap: 'wrap',
    gap: spacing.medium,
    marginBlockStart: spacing.medium,
    paddingBlockStart: spacing.medium,
    borderTopWidth: 1,
    borderTopStyle: 'solid',
    borderTopColor: colors.border,
  },
})

interface Props {
  step: Step
  /** Controls that anyone may use, such as for what to look at. */
  before?: ReactNode
  /** Whether the page has what the step needs, so there's something to confirm. */
  isReady?: boolean
  children: ReactNode
}

export function StepFrame({ step, before, isReady = true, children }: Props) {
  const { project, isSaved, problem, error, confirm } = useProject()
  const accepted = project.acceptedSteps.includes(step)
  const { name, about } = STEPS[step]
  return (
    <>
      <h1>{name}</h1>
      <p>{about}</p>
      {!project.mine && (
        <p>
          This is {project.owner ?? 'someone else'}&apos;s project, so you can look but not change
          it. Duplicate it to work on a copy of your own.
        </p>
      )}
      {before}
      <fieldset disabled={!project.mine} aria-label={name} {...stylex.props(styles.controls)}>
        {children}
        {project.mine && (
          <div {...stylex.props(styles.end)}>
            <button type="button" disabled={!isSaved || !isReady || accepted} onClick={() => confirm(step)}>
              {accepted ? 'Confirmed' : 'Confirm'}
            </button>
            <span role="status">
              {problem !== null ? `Not saved. ${problem}` : isSaved ? 'Saved' : 'Saving…'}
            </span>
            {error && <ErrorAlert error={error} />}
          </div>
        )}
      </fieldset>
    </>
  )
}
