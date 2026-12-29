import type { AppRouter } from '@model-runner/backend/api'
import { useQuery } from '@tanstack/react-query'
import { useRouteContext } from '@tanstack/react-router'
import type { inferRouterOutputs } from '@trpc/server'
import { useProject } from '../projects/editor.ts'

export type RunResult = inferRouterOutputs<AppRouter>['runs']['get']

/** A finished run, which never changes. */
export function useRun(runId: string) {
  const { trpc } = useRouteContext({ from: '__root__' })
  const projectId = useProject().project.id
  return useQuery(trpc.runs.get.queryOptions({ projectId, runId }, { staleTime: Infinity }))
}
