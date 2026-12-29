import type { AppRouter } from '@model-runner/backend/api'
import { keepPreviousData, useQuery } from '@tanstack/react-query'
import { useRouteContext } from '@tanstack/react-router'
import type { inferRouterOutputs } from '@trpc/server'
import { useProject } from '../projects/editor.ts'

export type SalesCheck = inferRouterOutputs<AppRouter>['sales']['check']

const POLL_MS = 1000

/** The last check, and the one under way, which it follows until that ends. */
export function useSalesCheck() {
  const { trpc } = useRouteContext({ from: '__root__' })
  const { id: projectId, settingsVersion } = useProject().project
  return useQuery(
    trpc.sales.check.queryOptions(
      { projectId, settingsVersion },
      {
        placeholderData: keepPreviousData,
        refetchInterval: ({ state }) => (state.data?.job?.active ? POLL_MS : false),
      },
    ),
  )
}

/** What the sales' queries are asked with, so that a save or a new check asks again. */
export function useSalesInput() {
  const { id: projectId, settingsVersion } = useProject().project
  const { data } = useSalesCheck()
  return { input: { projectId, settingsVersion, checkId: data?.last?.id ?? null }, ready: !!data }
}
