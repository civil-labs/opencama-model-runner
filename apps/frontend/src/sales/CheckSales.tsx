/** Runs openavmkit's time adjustment and sales scrutiny, and says how old the last result is. */
import { useMutation, useQueryClient } from '@tanstack/react-query'
import { useRouteContext } from '@tanstack/react-router'
import { askAgain } from '../api.ts'
import { ErrorAlert } from '../components/ErrorAlert.tsx'
import { JobProgress } from '../components/JobProgress.tsx'
import { moment } from '../format.ts'
import { useProject } from '../projects/editor.ts'
import { useSalesCheck } from './useSalesCheck.ts'

export function CheckSales() {
  const { trpc } = useRouteContext({ from: '__root__' })
  const queryClient = useQueryClient()
  const { project, settings, isSaved } = useProject()
  const projectId = project.id
  const { data, error } = useSalesCheck()
  const again = () => askAgain(queryClient, trpc.sales.check.queryFilter())
  const start = useMutation(trpc.sales.startCheck.mutationOptions({ onSettled: again }))
  const cancel = useMutation(trpc.sales.cancelCheck.mutationOptions({ onSettled: again }))
  if (error) return <ErrorAlert error={error} />
  if (!data) return <p>Loading…</p>
  const { last, job } = data
  const problem = start.error ?? cancel.error
  return (
    <>
      <h2>Check sales</h2>
      <p>
        openavmkit adjusts prices to the valuation date, and flags sales that look unusual for you
        to review. Flagged sales are left out unless you keep them.
      </p>
      {last ? (
        <p>
          {last.isCurrent ? 'Up to date' : '⚠ Out of date'}. Sales were last checked on{' '}
          {moment(last.startedAt)}.
          {!last.isCurrent && ' Something has changed since, so check them again.'}
        </p>
      ) : (
        <p>Sales haven&apos;t been checked yet.</p>
      )}
      {job?.active ? (
        <>
          <JobProgress name="Sales check" job={job} isCancelling={cancel.isSuccess} />
          <p>
            <button
              type="button"
              disabled={cancel.isPending || cancel.isSuccess}
              onClick={() => cancel.mutate({ projectId })}
            >
              Cancel
            </button>
          </p>
        </>
      ) : (
        <p>
          <button
            type="button"
            disabled={!isSaved || start.isPending || settings.groups.length === 0}
            onClick={() => {
              cancel.reset()
              start.mutate({ projectId })
            }}
          >
            Check sales
          </button>
          {settings.groups.length === 0 && ' Add a model group first.'}
        </p>
      )}
      {job?.state === 'cancelled' && <p>The last check was cancelled.</p>}
      {job?.state === 'failed' && (
        <p role="alert">The last check failed. {job.error}</p>
      )}
      {problem && <ErrorAlert error={problem} />}
    </>
  )
}
