import type { AppRouter } from '@model-runner/backend/api'
import type { Engine } from '@model-runner/contracts'
import { keepPreviousData, useQuery } from '@tanstack/react-query'
import { useRouteContext } from '@tanstack/react-router'
import type { inferRouterOutputs } from '@trpc/server'
import { useProject } from '../projects/editor.ts'

export type Run = inferRouterOutputs<AppRouter>['runs']['list'][number]

const POLL_MS = 1000

export const MODELS: Record<Engine | 'ensemble' | 'existing', string> = {
  lightgbm: 'LightGBM',
  mra: 'MRA',
  multi_mra: 'Multi-MRA',
  ensemble: 'Ensemble',
  existing: 'Existing values',
}

/** Every run, the newest first. It follows one that's under way until that ends. */
export function useRuns() {
  const { trpc } = useRouteContext({ from: '__root__' })
  const { id: projectId, settingsVersion } = useProject().project
  return useQuery(
    trpc.runs.list.queryOptions(
      { projectId, settingsVersion },
      {
        placeholderData: keepPreviousData,
        refetchInterval: ({ state }) => (state.data?.some((run) => run.active) ? POLL_MS : false),
      },
    ),
  )
}

export const modelName = (model: string) => MODELS[model as keyof typeof MODELS]

export const runName = ({ name }: Pick<Run, 'name'>) => name ?? 'Unnamed run'
