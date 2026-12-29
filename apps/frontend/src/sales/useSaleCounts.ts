import type { AppRouter } from '@model-runner/backend/api'
import type { SaleStatus } from '@model-runner/contracts'
import { keepPreviousData, useQuery } from '@tanstack/react-query'
import { useRouteContext } from '@tanstack/react-router'
import type { inferRouterOutputs } from '@trpc/server'
import { useProject } from '../projects/editor.ts'

export type SaleCounts = inferRouterOutputs<AppRouter>['sales']['counts']
export type Counts = Partial<Record<SaleStatus, number>>

/** By the saved settings. Each save asks again, and the last ones stay until then. */
export function useSaleCounts() {
  const { trpc } = useRouteContext({ from: '__root__' })
  const { id: projectId, settingsVersion } = useProject().project
  return useQuery(
    trpc.sales.counts.queryOptions(
      { projectId, settingsVersion },
      { placeholderData: keepPreviousData, staleTime: Infinity },
    ),
  )
}
