/** Every run of the project, with the progress of one that's under way. */
import type { JobState } from '@model-runner/contracts'
import * as stylex from '@stylexjs/stylex'
import { useMutation, useQueryClient } from '@tanstack/react-query'
import { Link, useRouteContext } from '@tanstack/react-router'
import { askAgain } from '../api.ts'
import { ErrorAlert } from '../components/ErrorAlert.tsx'
import { JobProgress } from '../components/JobProgress.tsx'
import { table } from '../components/table.ts'
import { elapsed, moment } from '../format.ts'
import { useProject } from '../projects/editor.ts'
import { runName, type Run } from './useRuns.ts'

const STATES: Record<JobState, string> = {
  queued: 'Waiting',
  running: 'Running',
  succeeded: 'Finished',
  failed: 'Failed',
  cancelled: 'Cancelled',
}

const styles = stylex.create({
  error: { marginBlock: '0.25rem', maxWidth: '30rem', overflowWrap: 'anywhere' },
})

export function RunList({ runs }: { runs: readonly Run[] }) {
  if (runs.length === 0) return <p>There are no runs yet.</p>
  return (
    <div {...stylex.props(table.scroll)}>
      <table aria-label="Runs" {...stylex.props(table.table)}>
        <thead>
          <tr>
            {['Run', 'Status', 'Started by', 'When', 'Took', 'Settings'].map((name) => (
              <th key={name} scope="col" {...stylex.props(table.cell)}>
                {name}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {runs.map((run) => (
            <Row key={run.id} run={run} />
          ))}
        </tbody>
      </table>
    </div>
  )
}

function Row({ run }: { run: Run }) {
  const { trpc } = useRouteContext({ from: '__root__' })
  const queryClient = useQueryClient()
  const { id: projectId, mine } = useProject().project
  const cancel = useMutation(
    trpc.runs.cancel.mutationOptions({
      onSettled: () => askAgain(queryClient, trpc.runs.list.queryFilter()),
    }),
  )
  const { id: runId, state, startedAt, finishedAt } = run
  const name = runName(run)
  return (
    <tr>
      <th scope="row" {...stylex.props(table.cell)}>
        {state === 'succeeded' ? (
          <Link
            to="/projects/$projectId/$step"
            params={{ projectId, step: 'results' }}
            search={{ run: runId }}
          >
            {name}
          </Link>
        ) : (
          name
        )}
      </th>
      <td {...stylex.props(table.cell)}>
        {run.active ? (
          <>
            <JobProgress name={name} job={run} isCancelling={cancel.isSuccess} />
            {mine && (
              <button
                type="button"
                disabled={cancel.isPending || cancel.isSuccess}
                onClick={() => cancel.mutate({ projectId, runId })}
              >
                Cancel
              </button>
            )}
          </>
        ) : (
          STATES[state]
        )}
        {run.error && <p {...stylex.props(styles.error)}>{run.error}</p>}
        {cancel.error && <ErrorAlert error={cancel.error} />}
      </td>
      <td {...stylex.props(table.cell)}>{run.startedBy ?? 'Someone'}</td>
      <td {...stylex.props(table.cell)}>{moment(run.createdAt)}</td>
      <td {...stylex.props(table.cell)}>
        {startedAt && finishedAt
          ? elapsed(Date.parse(finishedAt) - Date.parse(startedAt))
          : '–'}
      </td>
      <td {...stylex.props(table.cell)}>{run.isCurrent ? 'As they are now' : 'Changed since'}</td>
    </tr>
  )
}
