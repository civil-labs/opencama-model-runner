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
import { lastSalesCheck, salesCheckInputs } from '../jobs/index.ts'
import type { SaleDecisions } from '../db/schema.ts'
import type { Imported, Properties } from '../properties/index.ts'
import { choicesProblem, fitsLinear } from '../properties/variables.ts'
import { changedStep, newSettings, problemWith } from '../projects/settings.ts'
import { changeProject, decisionsOf, projectState } from '../projects/store.ts'
import { change, readyDataset, signedIn, t } from './procedures.ts'

const { projects, datasets, users } = tables

const timeZone = z.string().refine((name) => {
  try {
    return Boolean(new Intl.DateTimeFormat('en', { timeZone: name }))
  } catch {
    return false
  }
}, "This isn't a time zone.")

/** The steps that are built. Accepting one says that its result looks right. */
const confirmable = ['data', 'groups', 'sales', 'evaluate', 'variables'] as const satisfies readonly Step[]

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
        name: z.string().trim().min(1, 'Give the project a name.').max(120),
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
    .input(z.object({ step: z.enum(confirmable) }))
    .mutation(async ({ ctx: { db, project, properties }, input: { step, settingsVersion } }) => {
      const last = await lastSalesCheck(db, project.id)
      const decisions = await decisionsOf(db, project.id)
      const inputs = salesCheckInputs(project.settings, decisions)
      const problem =
        notReady(step, project, last?.inputsHash === inputs) ??
        (step === 'variables'
          ? await variablesProblem(
              properties,
              await readyDataset(db, project.datasetId),
              project.settings,
              decisions,
            )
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
  if (!settings.groups.some((group) => group.modeled)) {
    return 'Add at least one group, and choose to model it.'
  }
  return null
}

/** Why models couldn't be run with the variables that are chosen. */
async function variablesProblem(
  properties: Properties,
  dataset: Imported,
  settings: ProjectSettings,
  decisions: SaleDecisions,
): Promise<string | null> {
  const byGroup = await properties.variables(dataset, settings, decisions)
  for (const [i, group] of settings.groups.entries()) {
    if (!group.modeled) continue
    const variables = byGroup[i]!
    const problem = choicesProblem(group, new Set(variables.map(({ name }) => name)))
    if (problem) return problem
    const blank = variables.find(
      (v) => group.linear_variables.includes(v.name) && !fitsLinear(v, v),
    )
    if (blank) {
      return `Linear models can't use ${blank.label} for ${group.name}, because it has blanks.`
    }
  }
  return null
}
