/** A project's runs of the models. */
import { TRPCError } from '@trpc/server'
import { z } from 'zod'
import { addJob, cancelJob, isFinished, listRuns, runInputs } from '../jobs/index.ts'
import { changedElsewhere, decisionsOf } from '../projects/store.ts'
import { variablesProblem } from '../properties/variables.ts'
import { change, ofProject, projectOwner, readyDataset, refusable, t } from './procedures.ts'

export const runsRouter = t.router({
  /** Every one, the newest first. The version is there so that a page asks again after a save. */
  list: ofProject
    .input(z.object({ settingsVersion: z.int() }))
    .query(async ({ ctx, input: { projectId } }) => {
      const now = runInputs(ctx.settings, ctx.decisions)
      const runs = await listRuns(ctx, projectId)
      return runs.map(({ runId, name, startedBy, state, progress, error, ...run }) => ({
        id: runId,
        name,
        startedBy,
        state,
        active: !isFinished(state),
        progress,
        error,
        createdAt: run.createdAt.toISOString(),
        startedAt: run.startedAt?.toISOString() ?? null,
        finishedAt: run.finishedAt?.toISOString() ?? null,
        /** Whether running the project now would do the same again. */
        isCurrent: runInputs(run.settings, run.saleDecisions) === now,
      }))
    }),

  /** Queues a run of the project as it's saved. Later changes don't touch the run. */
  start: change
    .input(z.object({ name: z.string().trim().max(120).nullable() }))
    .mutation(async ({ ctx, input: { projectId, settingsVersion, name } }) => {
      const { db, project, properties } = ctx
      if (project.settingsVersion !== settingsVersion) throw changedElsewhere()
      // Models can change after their variables were confirmed.
      if (project.acceptedSteps.includes('variables')) {
        const dataset = await readyDataset(db, project.datasetId)
        const decisions = await decisionsOf(db, projectId)
        const found = await properties.variables(dataset, project.settings, decisions)
        const message = variablesProblem(project.settings.groups, found)
        if (message) throw new TRPCError({ code: 'PRECONDITION_FAILED', message })
      }
      const userId = ctx.session.user.id
      await refusable(
        addJob(ctx, { kind: 'run_models', projectId, userId, name: name || undefined }),
      )
    }),

  cancel: projectOwner
    .input(z.object({ runId: z.uuid() }))
    .mutation(async ({ ctx, input: { projectId, runId } }) => {
      const run = (await listRuns(ctx, projectId)).find((found) => found.runId === runId)
      if (!run) throw new TRPCError({ code: 'NOT_FOUND', message: "This run doesn't exist." })
      await refusable(cancelJob(ctx, run.id))
    }),
})
