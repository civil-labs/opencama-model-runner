import {
  acceptedAfterChange,
  projectSettings,
  steps,
  type ProjectSettings,
  type Step,
} from '@model-runner/contracts'
import { TRPCError } from '@trpc/server'
import { and, desc, eq, sql } from 'drizzle-orm'
import { z } from 'zod'
import { datasetSummary } from '../datasets/summary.ts'
import { tables, type Database } from '../db/index.ts'
import { changedStep, newSettings, problemWith } from '../projects/settings.ts'
import { projectOwner, signedIn, t } from './procedures.ts'

const { projects, datasets, users } = tables

const timeZone = z.string().refine((name) => {
  try {
    return Boolean(new Intl.DateTimeFormat('en', { timeZone: name }))
  } catch {
    return false
  }
}, "This isn't a time zone.")

/** Every change says which version it started from. */
const change = projectOwner.input(z.object({ settingsVersion: z.int() }))

/** The steps that are built. Accepting one says that its result looks right. */
const confirmable = ['data', 'groups'] as const satisfies readonly Step[]

/** What a change returns: enough to make the next one. */
const state = {
  settings: projects.settings,
  settingsVersion: projects.settingsVersion,
  acceptedSteps: projects.acceptedSteps,
}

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
        ...state,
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
      return update(db, project.id, settingsVersion, {
        settings,
        ...(changed && { acceptedSteps: acceptedAfterChange(project.acceptedSteps, changed) }),
      })
    }),

  confirm: change
    .input(z.object({ step: z.enum(confirmable) }))
    .mutation(async ({ ctx: { db, project }, input: { step, settingsVersion } }) => {
      const problem = notReady(step, project.settings, project.acceptedSteps)
      if (problem) throw new TRPCError({ code: 'PRECONDITION_FAILED', message: problem })
      const accepted = new Set([...project.acceptedSteps, step])
      return update(db, project.id, settingsVersion, {
        acceptedSteps: steps.filter((s) => accepted.has(s)),
      })
    }),
})

/** Why a step can't be confirmed yet. */
function notReady(step: Step, settings: ProjectSettings, accepted: Step[]): string | null {
  if (step !== 'groups') return null
  if (!accepted.includes('data')) return 'Confirm the Data step first.'
  if (!settings.groups.some((group) => group.modeled)) {
    return 'Add at least one group, and choose to model it.'
  }
  return null
}

/**
 * Every change raises the version, so of two that started from the same one, only
 * the first is saved.
 */
async function update(
  db: Database,
  id: string,
  from: number,
  changes: { settings?: ProjectSettings; acceptedSteps?: Step[] },
) {
  const [saved] = await db
    .update(projects)
    .set({
      ...changes,
      settingsVersion: sql`${projects.settingsVersion} + 1`,
      updatedAt: sql`now()`,
    })
    .where(and(eq(projects.id, id), eq(projects.settingsVersion, from)))
    .returning(state)
  if (!saved) {
    throw new TRPCError({
      code: 'CONFLICT',
      message: 'This project was changed somewhere else, such as in another tab. Reload the page.',
    })
  }
  return saved
}

async function readyDataset(db: Database, id: string) {
  const [dataset] = await db.select().from(datasets).where(eq(datasets.id, id))
  if (dataset?.status !== 'ready') {
    throw new TRPCError({ code: 'PRECONDITION_FAILED', message: "This dataset isn't ready yet." })
  }
  return { legalAsOf: dataset.legalAsOf, summary: datasetSummary.parse(dataset.summary) }
}
