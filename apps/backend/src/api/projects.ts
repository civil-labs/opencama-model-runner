import {
  acceptedAfterChange,
  projectSettings,
  steps,
  type ProjectSettings,
  type Step,
} from '@model-runner/contracts'
import { TRPCError } from '@trpc/server'
import { desc, eq, sql } from 'drizzle-orm'
import { z } from 'zod'
import { tables } from '../db/index.ts'
import { lastSalesCheck, listRuns, runInputs, salesCheckInputs } from '../jobs/index.ts'
import { variablesProblem } from '../properties/variables.ts'
import { changedStep, newSettings, problemWith } from '../projects/settings.ts'
import { changeProject, decisionsOf, projectState } from '../projects/store.ts'
import { change, readyDataset, signedIn, t } from './procedures.ts'

const { projects, datasets, users, saleDecisions } = tables
const projectName = z.string().trim().min(1, 'Give the project a name.').max(120)
const ROWS_AT_ONCE = 1000

const timeZone = z.string().refine((name) => {
  try {
    return Boolean(new Intl.DateTimeFormat('en', { timeZone: name }))
  } catch {
    return false
  }
}, "This isn't a time zone.")

export const projectsRouter = t.router({
  list: signedIn.query(({ ctx }) =>
    ctx.db
      .select({
        id: projects.id,
        name: projects.name,
        owner: users.name,
        mine: sql<boolean>`${projects.ownerId} = ${ctx.session.user.id}`,
        legalAsOf: datasets.legalAsOf,
        updatedAt: projects.updatedAt,
      })
      .from(projects)
      .innerJoin(users, eq(users.id, projects.ownerId))
      .innerJoin(datasets, eq(datasets.id, projects.datasetId))
      .orderBy(desc(projects.updatedAt))
      .then((rows) =>
        rows.map((row) => ({
          ...row,
          legalAsOf: row.legalAsOf.toISOString(),
          updatedAt: row.updatedAt.toISOString(),
        })),
      ),
  ),

  get: signedIn.input(z.object({ id: z.uuid() })).query(async ({ ctx, input }) => {
    const [found] = await ctx.db
      .select({
        id: projects.id,
        name: projects.name,
        owner: users.name,
        ownerId: projects.ownerId,
        datasetId: projects.datasetId,
        ...projectState,
      })
      .from(projects)
      .innerJoin(users, eq(users.id, projects.ownerId))
      .where(eq(projects.id, input.id))
    if (!found) throw new TRPCError({ code: 'NOT_FOUND', message: "This project doesn't exist." })
    const { ownerId, datasetId, ...project } = found
    const { legalAsOf, summary } = await readyDataset(ctx.db, datasetId)
    return {
      ...project,
      mine: ownerId === ctx.session.user.id,
      dataset: { id: datasetId, legalAsOf: legalAsOf.toISOString(), summary },
    }
  }),

  create: signedIn
    .input(
      z.object({
        name: projectName,
        datasetId: z.uuid(),
        timeZone,
      }),
    )
    .mutation(async ({ ctx, input }) => {
      const dataset = await readyDataset(ctx.db, input.datasetId)
      const [project] = await ctx.db
        .insert(projects)
        .values({
          name: input.name,
          ownerId: ctx.session.user.id,
          datasetId: input.datasetId,
          settings: newSettings(dataset, input.timeZone),
        })
        .returning({ id: projects.id })
      return project!
    }),

  /**
   * Makes the caller a project of their own from anyone's: the settings and the sale
   * decisions, and not the checks or runs. They confirm its steps themselves.
   */
  duplicate: signedIn
    .input(z.object({ from: z.uuid(), name: projectName }))
    .mutation(({ ctx, input: { from, name } }) =>
      ctx.db.transaction(async (tx) => {
        // Changes to its settings and decisions wait, so the copy has both as they were at one time.
        const [original] = await tx
          .select()
          .from(projects)
          .where(eq(projects.id, from))
          .for('share')
        if (!original) {
          throw new TRPCError({ code: 'NOT_FOUND', message: "This project doesn't exist." })
        }
        const [copy] = await tx
          .insert(projects)
          .values({
            name,
            ownerId: ctx.session.user.id,
            datasetId: original.datasetId,
            settings: original.settings,
            duplicatedFromId: from,
          })
          .returning({ id: projects.id })
        const decisions = await tx
          .select()
          .from(saleDecisions)
          .where(eq(saleDecisions.projectId, from))
        // Postgres takes at most 65,535 values in one statement.
        for (let i = 0; i < decisions.length; i += ROWS_AT_ONCE) {
          const rows = decisions.slice(i, i + ROWS_AT_ONCE)
          await tx
            .insert(saleDecisions)
            .values(rows.map((decision) => ({ ...decision, projectId: copy!.id })))
        }
        return copy!
      }),
    ),

  /** Saves all of the settings. It clears the first step they change, and every later one. */
  save: change
    .input(z.object({ settings: projectSettings }))
    .mutation(async ({ ctx: { db, project }, input: { settings, settingsVersion } }) => {
      const { summary } = await readyDataset(db, project.datasetId)
      const problem = problemWith(settings, summary)
      if (problem) throw new TRPCError({ code: 'BAD_REQUEST', message: problem })
      const changed = changedStep(project.settings, settings)
      return changeProject(db, project.id, settingsVersion, {
        settings,
        ...(changed && { acceptedSteps: acceptedAfterChange(project.acceptedSteps, changed) }),
      })
    }),

  confirm: change
    .input(z.object({ step: z.enum(steps) }))
    .mutation(async ({ ctx, input: { step, settingsVersion } }) => {
      const { db, project, properties } = ctx
      const last = await lastSalesCheck(db, project.id)
      const decisions = await decisionsOf(db, project.id)
      const inputs = salesCheckInputs(project.settings, decisions)
      const problem =
        notReady(step, project, last?.inputsHash === inputs) ??
        (step === 'variables'
          ? variablesProblem(
              project.settings.groups,
              await properties.variables(
                await readyDataset(db, project.datasetId),
                project.settings,
                decisions,
              ),
            )
          : null) ??
        (step === 'models' || step === 'results'
          ? runProblem(await listRuns(ctx, project.id), runInputs(project.settings, decisions))
          : null)
      if (problem) throw new TRPCError({ code: 'PRECONDITION_FAILED', message: problem })
      const accepted = new Set([...project.acceptedSteps, step])
      return changeProject(db, project.id, settingsVersion, {
        acceptedSteps: steps.filter((s) => accepted.has(s)),
      })
    }),
})

/** Why a step can't be confirmed yet. */
function notReady(
  step: Step,
  { settings, acceptedSteps: accepted }: { settings: ProjectSettings; acceptedSteps: Step[] },
  checkIsCurrent: boolean,
): string | null {
  if (step === 'data') return null
  if (!accepted.includes('data')) return 'Confirm the Data step first.'
  if (step === 'sales') {
    if (!accepted.includes('groups')) return 'Confirm the Model groups step first.'
    return checkIsCurrent ? null : 'Check sales first. The last check is missing or out of date.'
  }
  if (step === 'evaluate') {
    return accepted.includes('sales') ? null : 'Confirm the Sales step first.'
  }
  // Evaluate can be skipped.
  if (step === 'variables') return accepted.includes('sales') ? null : 'Confirm the Sales step first.'
  if (step === 'models') {
    return accepted.includes('variables') ? null : 'Confirm the Variables step first.'
  }
  if (step === 'results') return accepted.includes('models') ? null : 'Confirm the Models step first.'
  if (!settings.groups.some((group) => group.modeled)) {
    return 'Add at least one group, and choose to model it.'
  }
  return null
}

/** What accepting the models is about: a finished run of the project as it is now. */
function runProblem(runs: Awaited<ReturnType<typeof listRuns>>, inputs: string): string | null {
  const isDone = runs.some(
    (run) =>
      run.state === 'succeeded' && runInputs(run.settings, run.saleDecisions) === inputs,
  )
  return isDone ? null : 'Run the models first. No finished run has the settings as they are now.'
}
