/** How far a job is, for as long as it's waiting or running. */
import * as stylex from '@stylexjs/stylex'
import { useEffect, useState } from 'react'
import { elapsed } from '../format.ts'
import { spacing } from '../theme/tokens.stylex.ts'

const styles = stylex.create({
  row: { display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: spacing.small },
})

interface Props {
  name: string
  /** Someone asked to cancel it, and it hasn't stopped yet. */
  isCancelling: boolean
  job: {
    state: string
    progress: { message: string; fraction: number | null } | null
    startedAt: string | null
  }
}

export function JobProgress({ name, isCancelling, job: { state, progress, startedAt } }: Props) {
  const [now, setNow] = useState(() => Date.now())
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 1000)
    return () => clearInterval(timer)
  }, [])
  const message =
    isCancelling
      ? 'Cancelling'
      : state === 'queued'
        ? 'Waiting for its turn'
        : (progress?.message ?? 'Starting')
  return (
    <div {...stylex.props(styles.row)}>
      <progress aria-label={name} value={progress?.fraction ?? undefined} />
      <span>{message}</span>
      {startedAt && <span>{elapsed(now - Date.parse(startedAt))}</span>}
    </div>
  )
}
