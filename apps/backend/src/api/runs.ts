/** A project's runs of the models. */
import { TRPCError } from '@trpc/server'
import { eq } from 'drizzle-orm'
import { z } from 'zod'
import { tables } from '../db/index.ts'
import { addJob, cancelJob, finishedRun, isFinished, listRuns, runInputs } from '../jobs/index.ts'
import { changedElsewhere, decisionsOf } from '../projects/store.ts'
import { measures } from '../properties/index.ts'
import { variablesOf, variablesProblem } from '../properties/variables.ts'
import type { RatioStudy } from '../sales/check.ts'
import { change, ofProject, projectOwner, readyDataset, refusable, t } from './procedures.ts'

const { runMetrics } = tables

/** The part of the worker's run.json that's kept in the database. */
const runResult = z.object({
  final_model: z.record(z.string(), z.string()),
  valued_parcels: z.int(),
})

/** A finished run of the project. */
const ofRun = ofProject.input(z.object({ runId: z.uuid() })).use(async ({ ctx, input, next }) => {
  const run = await finishedRun(ctx.db, input.runId)
  if (run?.projectId !== input.projectId) {
    throw new TRPCError({ code: 'NOT_FOUND', message: 'There is no finished run like this.' })
  }
  return next({ ctx: { ...ctx, run } })
})

function studyOf(row: typeof runMetrics.$inferSelect): { model: string; study: RatioStudy } {
  const figure = (value: number | null, low: number | null, high: number | null) =>
    value === null ? null : { value, low, high }
  return {
    model: row.model,
    study: {
      sales: row.sales,
      median: figure(row.median, row.medianLow, row.medianHigh),
      cod: figure(row.cod, row.codLow, row.codHigh),
      prd: figure(row.prd, row.prdLow, row.prdHigh),
      prb: figure(row.prb, row.prbLow, row.prbHigh),
    },
  }
}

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

  /** What a finished run found, and what it ran with. */
  get: ofRun.query(async ({ ctx: { db, dataset, run } }) => {
    const metrics = await db.select().from(runMetrics).where(eq(runMetrics.runId, run.id))
    const { final_model: finals, valued_parcels: valuedParcels } = runResult.parse(run.result)
    const { settings } = run
    const choices = Object.values(run.saleDecisions)
    return {
      id: run.id,
      name: run.name,
      startedBy: run.startedBy,
      createdAt: run.createdAt.toISOString(),
      settings,
      salesKept: choices.filter((choice) => choice === 'keep').length,
      salesExcluded: choices.filter((choice) => choice === 'exclude').length,
      versions: run.toolVersions ?? {},
      valuedParcels,
      /** What each variable is called. */
      variables: variablesOf(dataset.summary, settings).map(({ name, label }) => ({ name, label })),
      groups: settings.groups
        .filter((group) => group.modeled)
        .map(({ id, name, category }) => ({
          id,
          name,
          category,
          /** Whose values are the group's, or null if it had too few sales to be valued. */
          finalModel: finals[id] ?? null,
          studies: metrics.filter((row) => row.modelGroup === id).map(studyOf),
        })),
    }
  }),

  /** Every parcel's value, in the order of the map's parcels. */
  values: ofRun
    .input(z.object({ measure: z.enum(measures) }))
    .query(({ ctx: { properties, dataset, run }, input: { measure } }) =>
      properties.runValues(dataset, run.folder, run.settings, measure),
    ),

  parcel: ofRun
    .input(z.object({ parcelId: z.string() }))
    .query(({ ctx: { properties, dataset, run }, input: { parcelId } }) =>
      properties.runParcel(dataset, run.folder, run.settings, parcelId),
    ),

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
