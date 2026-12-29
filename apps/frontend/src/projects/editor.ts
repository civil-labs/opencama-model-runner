/**
 * An open project and the way to change it. Changes save by themselves, one save at a
 * time, and only when they make sense.
 */
import type { AppRouter } from '@model-runner/backend/api'
import { projectSettings, type ProjectSettings } from '@model-runner/contracts'
import { useMutation, useQueryClient, useSuspenseQuery } from '@tanstack/react-query'
import { useBlocker, useRouteContext } from '@tanstack/react-router'
import type { inferRouterOutputs } from '@trpc/server'
import { createContext, use, useCallback, useEffect, useState } from 'react'

export type Project = inferRouterOutputs<AppRouter>['projects']['get']
export type DatasetField = Project['dataset']['summary']['fields'][number]
type Saved = inferRouterOutputs<AppRouter>['projects']['save']
export type SaleDecision = { choice: 'keep' | 'exclude'; note: string | null }
export type ConfirmableStep = 'data' | 'groups' | 'sales' | 'evaluate' | 'variables'

/** Typing makes many changes, and they're saved together. */
const SAVE_AFTER_MS = 300

export function useProjectEditor(projectId: string) {
  const { trpc } = useRouteContext({ from: '__root__' })
  const queryClient = useQueryClient()
  const query = trpc.projects.get.queryOptions({ id: projectId })
  const { data: project } = useSuspenseQuery(query)
  // What's on the page and hasn't been saved yet.
  const [draft, setDraft] = useState<ProjectSettings | null>(null)

  const keep = (saved: Saved) => {
    queryClient.setQueryData(query.queryKey, (old) => old && { ...old, ...saved })
    void queryClient.invalidateQueries(trpc.projects.list.queryFilter())
  }
  const saving = useMutation(
    trpc.projects.save.mutationOptions({
      onSuccess: (saved, sent) => {
        keep(saved)
        // It may have changed again in the meantime.
        setDraft((now) => (now === sent.settings ? null : now))
      },
    }),
  )
  const confirming = useMutation(trpc.projects.confirm.mutationOptions({ onSuccess: keep }))

  const deciding = useMutation(trpc.sales.decide.mutationOptions({ onSuccess: keep }))

  const checked = draft && projectSettings.safeParse(draft)
  const problem = checked?.error?.issues[0]?.message ?? null
  const { settingsVersion } = project
  const busy = saving.isPending || confirming.isPending || deciding.isPending
  const { mutate: save, error: saveError } = saving
  useEffect(() => {
    if (!draft || problem !== null || busy || saveError) return
    const send = () => save({ projectId, settingsVersion, settings: draft })
    const timer = setTimeout(send, SAVE_AFTER_MS)
    return () => clearTimeout(timer)
  }, [draft, problem, busy, saveError, save, projectId, settingsVersion])

  const unsaved = draft !== null
  useBlocker({
    shouldBlockFn: ({ next }) =>
      unsaved &&
      !next.pathname.startsWith(`/projects/${projectId}/`) &&
      !window.confirm("Your last changes aren't saved. Leave anyway?"),
    enableBeforeUnload: () => unsaved,
  })

  const saved = project.settings
  const { reset } = saving
  const edit = useCallback(
    (change: (settings: ProjectSettings) => ProjectSettings) => {
      // A new change is worth another try.
      reset()
      setDraft((now) => change(now ?? saved))
    },
    [reset, saved],
  )

  return {
    project,
    /** With changes that aren't saved yet. */
    settings: draft ?? saved,
    edit,
    /** Whether everything on the page is saved. */
    isSaved: !unsaved && !busy,
    /** Why the changes can't be saved, for the person to fix. */
    problem,
    error: saveError ?? confirming.error ?? deciding.error,
    confirm: (step: ConfirmableStep) => confirming.mutate({ projectId, settingsVersion, step }),
    /** Keeps or excludes a sale, or takes that back. */
    decide: (saleId: string, decision: SaleDecision | null) =>
      deciding.mutate({ projectId, settingsVersion, saleId, decision }),
  }
}
export type ProjectEditor = ReturnType<typeof useProjectEditor>

export const ProjectContext = createContext<ProjectEditor | null>(null)

/** The open project, for its steps. */
export function useProject(): ProjectEditor {
  const editor = use(ProjectContext)
  if (!editor) throw new Error('There is no open project here')
  return editor
}
