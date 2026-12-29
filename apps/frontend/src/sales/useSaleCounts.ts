import type { AppRouter } from '@model-runner/backend/api'
import type { SaleStatus } from '@model-runner/contracts'
import { keepPreviousData, useQuery } from '@tanstack/react-query'
import { useRouteContext } from '@tanstack/react-router'
import type { inferRouterOutputs } from '@trpc/server'
import { useSalesInput } from './useSalesCheck.ts'

export type SaleCounts = inferRouterOutputs<AppRouter>['sales']['counts']
export type Counts = Partial<Record<SaleStatus, number>>

/** By the saved settings and the last check. The last ones stay until new ones are there. */
export function useSaleCounts() {
  const { trpc } = useRouteContext({ from: '__root__' })
  const { input, ready } = useSalesInput()
  return useQuery(
    trpc.sales.counts.queryOptions(input, {
      enabled: ready,
      placeholderData: keepPreviousData,
      staleTime: Infinity,
    }),
  )
}
