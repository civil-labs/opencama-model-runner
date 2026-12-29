import type { AppRouter } from '@model-runner/backend/api'
import { keepPreviousData, useQuery } from '@tanstack/react-query'
import { useRouteContext } from '@tanstack/react-router'
import type { inferRouterOutputs } from '@trpc/server'
import { useProject } from '../projects/editor.ts'

export type Preview = inferRouterOutputs<AppRouter>['properties']['preview']

/** Where the saved groups put each parcel. Each save asks again, and the last one stays until then. */
export function usePreview() {
  const { trpc } = useRouteContext({ from: '__root__' })
  const { id: projectId, settingsVersion } = useProject().project
  return useQuery(
    trpc.properties.preview.queryOptions(
      { projectId, settingsVersion },
      { placeholderData: keepPreviousData, staleTime: Infinity },
    ),
  )
}
