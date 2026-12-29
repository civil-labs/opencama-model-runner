import { projectSettings } from '@model-runner/contracts'
import { initTRPC, TRPCError } from '@trpc/server'
import { eq } from 'drizzle-orm'
import { z } from 'zod'
import type { Services } from '../app.ts'
import type { Session } from '../auth/sessions.ts'
import type { CivilOs } from '../civil-os/client.ts'
import { datasetSummary } from '../datasets/summary.ts'
import { tables, type Database } from '../db/index.ts'
import { JobRefused } from '../jobs/index.ts'
import { decisionsOf } from '../projects/store.ts'
import type { Imported } from '../properties/index.ts'

export interface ApiContext extends Services {
  session: Session | undefined
  /** civil-os, as the signed-in user. */
  civilOs: CivilOs
}

interface Meta {
  /** Who may call it, if that's fewer people than everyone signed in. */
  access?: 'owner'
}

export const t = initTRPC.context<ApiContext>().meta<Meta>().create({
  // The default sends the stack trace to the browser outside production.
  errorFormatter: ({ shape }) => ({ ...shape, data: { ...shape.data, stack: undefined } }),
})

/** For everything: there's nothing to see without signing in. */
export const signedIn = t.procedure.use(({ ctx, next }) => {
  if (!ctx.session) throw new TRPCError({ code: 'UNAUTHORIZED', message: 'Sign in first.' })
  return next({ ctx: { ...ctx, session: ctx.session } })
})

/**
 * For every change to a project: only its owner may make one. Everyone else can
 * look, or duplicate it.
 */
export const projectOwner = signedIn
  .meta({ access: 'owner' })
  .input(z.object({ projectId: z.uuid() }))
  .use(async ({ ctx, input, next }) => {
    const [project] = await ctx.db
      .select()
      .from(tables.projects)
      .where(eq(tables.projects.id, input.projectId))
    if (!project) {
      throw new TRPCError({ code: 'NOT_FOUND', message: "This project doesn't exist." })
    }
    if (project.ownerId !== ctx.session.user.id) {
      throw new TRPCError({
        code: 'FORBIDDEN',
        message: "Only the project's owner can change it. You can duplicate it instead.",
      })
    }
    return next({ ctx: { ...ctx, project } })
  })

/** For changes to its settings or sales: every one says which version it started from. */
export const change = projectOwner.input(z.object({ settingsVersion: z.int() }))

/** For looking at a project's data, with its settings and sale decisions as they're saved. */
export const ofProject = signedIn
  .input(z.object({ projectId: z.uuid() }))
  .use(async ({ ctx, input, next }) => {
    const [project] = await ctx.db
      .select()
      .from(tables.projects)
      .where(eq(tables.projects.id, input.projectId))
    if (!project) throw new TRPCError({ code: 'NOT_FOUND', message: "This project doesn't exist." })
    const [dataset, decisions] = await Promise.all([
      readyDataset(ctx.db, project.datasetId),
      decisionsOf(ctx.db, project.id),
    ])
    const settings = projectSettings.parse(project.settings)
    return next({ ctx: { ...ctx, dataset, settings, decisions } })
  })

/** A dataset that's been imported, which is all that a project can use. */
export async function readyDataset(
  db: Database,
  id: string,
): Promise<Imported & { legalAsOf: Date }> {
  const [dataset] = await db.select().from(tables.datasets).where(eq(tables.datasets.id, id))
  if (dataset?.status !== 'ready') {
    throw new TRPCError({ code: 'PRECONDITION_FAILED', message: "This dataset isn't ready yet." })
  }
  const { folder, legalAsOf, summary } = dataset
  return { folder, legalAsOf, summary: datasetSummary.parse(summary) }
}

const codes = {
  not_found: 'NOT_FOUND',
  already_active: 'CONFLICT',
  not_ready: 'PRECONDITION_FAILED',
} as const

/** Tells the caller why a job can't be added or cancelled. */
export async function refusable<T>(job: Promise<T>): Promise<T> {
  try {
    return await job
  } catch (error) {
    if (!(error instanceof JobRefused)) throw error
    throw new TRPCError({ code: codes[error.reason], message: error.message, cause: error })
  }
}
