/** A project's sales: which count and why, the check that finds odd ones, and decisions on them. */
import {
  acceptedAfterChange,
  saleStatuses,
  UNASSIGNED,
  type SaleStatus,
} from '@model-runner/contracts'
import { TRPCError } from '@trpc/server'
import { and, eq, sql } from 'drizzle-orm'
import { z } from 'zod'
import { tables } from '../db/index.ts'
import { saleChoices } from '../db/schema.ts'
import {
  addJob,
  cancelJob,
  isFinished,
  JobRefused,
  lastJob,
  lastSalesCheck,
  salesCheckInputs,
} from '../jobs/index.ts'
import { changeProject } from '../projects/store.ts'
import { salesCheck } from '../sales/check.ts'
import { change, ofProject, projectOwner, readyDataset, t } from './procedures.ts'

const { saleDecisions } = tables
type Counts = Partial<Record<SaleStatus, number>>

/**
 * By the settings and decisions as they're saved, and the last check. The version and the
 * check's ID are there so that a page asks again when either changes.
 */
const ofSales = ofProject
  .input(z.object({ settingsVersion: z.int(), checkId: z.uuid().nullable() }))
  .use(async ({ ctx, input, next }) => {
    const last = await lastSalesCheck(ctx.db, input.projectId)
    return next({ ctx: { ...ctx, checkFolder: last?.folder ?? null } })
  })

const filter = z.object({
  /** A group's ID, or null for sales in none. Leave it out for all. */
  group: z.string().nullable().optional(),
  status: z.enum(saleStatuses).optional(),
  parcelId: z.string().optional(),
})

export const salesRouter = t.router({
  /** How many sales each group has with each status. */
  counts: ofSales.query(async ({ ctx }) => {
    const { properties, dataset, settings, decisions, checkFolder } = ctx
    const rows = await properties.salesByStatus(dataset, settings, decisions, checkFolder)
    const countsAt = (place: number): Counts =>
      Object.fromEntries(rows.filter((r) => r.place === place).map((r) => [r.status, r.sales]))
    return {
      groups: settings.groups.map(({ id, name }, place) => ({ id, name, counts: countsAt(place) })),
      noGroup: countsAt(UNASSIGNED),
    }
  }),

  /** The newest first. Flagged ones have the check's reasons. */
  list: ofSales
    .input(filter.extend({ cursor: z.int().nonnegative().default(0) }))
    .query(async ({ ctx, input }) => {
      const { properties, dataset, settings, decisions, checkFolder } = ctx
      const { sales, next } = await properties.sales(
        dataset,
        settings,
        decisions,
        checkFolder,
        input,
        input.cursor,
      )
      const made = await ctx.db
        .select()
        .from(saleDecisions)
        .where(eq(saleDecisions.projectId, input.projectId))
      const decisionOn = new Map(made.map(({ saleId, choice, note }) => [saleId, { choice, note }]))
      return {
        sales: sales.map(({ place, ...sale }) => ({
          ...sale,
          group: settings.groups[place]?.id ?? null,
          decision: decisionOn.get(sale.id) ?? null,
        })),
        next,
      }
    }),

  /** Each parcel with a sale, once, by the best outcome that its sales had. */
  map: ofSales.input(filter).query(async ({ ctx, input }) => {
    const { properties, dataset, settings, decisions, checkFolder } = ctx
    return properties.soldParcels(dataset, settings, decisions, checkFolder, input)
  }),

  /** What the existing values' ratio studies in the last check were made from. */
  ratios: ofProject
    .input(z.object({ checkId: z.uuid().nullable() }))
    .query(async ({ ctx: { db, properties, dataset }, input }) => {
      const last = await lastSalesCheck(db, input.projectId)
      return last ? properties.ratios(dataset, last.folder) : []
    }),

  /** The last check that finished, and the job of the last one that was started. */
  check: ofProject
    .input(z.object({ settingsVersion: z.int() }))
    .query(async ({ ctx, input: { projectId } }) => {
      const job = await lastJob(ctx, { kind: 'check_sales', projectId })
      const last = await lastSalesCheck(ctx.db, projectId)
      return {
        last: last
          ? {
              id: last.id,
              startedAt: last.createdAt.toISOString(),
              isCurrent: last.inputsHash === salesCheckInputs(ctx.settings, ctx.decisions),
              ...salesCheck.parse(last.result),
            }
          : null,
        job: job
          ? {
              state: job.state,
              active: !isFinished(job.state),
              progress: job.progress,
              error: job.error,
              startedAt: job.startedAt?.toISOString() ?? null,
            }
          : null,
      }
    }),

  startCheck: projectOwner.mutation(async ({ ctx, input: { projectId } }) => {
    const userId = ctx.session.user.id
    await refusable(addJob(ctx, { kind: 'check_sales', projectId, userId }))
  }),

  cancelCheck: projectOwner.mutation(async ({ ctx, input: { projectId } }) => {
    const job = await lastJob(ctx, { kind: 'check_sales', projectId })
    if (job) await refusable(cancelJob(ctx, job.id))
  }),

  /** Keeps or excludes a sale, or takes that back. It puts the check out of date. */
  decide: change
    .input(
      z.object({
        saleId: z.uuid(),
        decision: z
          .object({
            choice: z.enum(saleChoices),
            note: z.string().trim().max(500).nullable(),
          })
          .nullable(),
      }),
    )
    .mutation(async ({ ctx: { db, project, properties }, input }) => {
      const { saleId, decision, projectId, settingsVersion } = input
      if (!(await properties.hasSale(await readyDataset(db, project.datasetId), saleId))) {
        throw new TRPCError({ code: 'NOT_FOUND', message: "This sale isn't in the dataset." })
      }
      return db.transaction(async (tx) => {
        const mine = and(eq(saleDecisions.projectId, projectId), eq(saleDecisions.saleId, saleId))
        const [before] = await tx.select().from(saleDecisions).where(mine)
        if (decision) {
          await tx
            .insert(saleDecisions)
            .values({ projectId, saleId, ...decision })
            .onConflictDoUpdate({
              target: [saleDecisions.projectId, saleDecisions.saleId],
              set: { ...decision, updatedAt: sql`now()` },
            })
        } else {
          await tx.delete(saleDecisions).where(mine)
        }
        // A note alone changes nothing that was accepted.
        const changed = before?.choice !== decision?.choice
        return changeProject(tx, projectId, settingsVersion, {
          ...(changed && { acceptedSteps: acceptedAfterChange(project.acceptedSteps, 'sales') }),
        })
      })
    }),
})

const codes = {
  not_found: 'NOT_FOUND',
  already_active: 'CONFLICT',
  not_ready: 'PRECONDITION_FAILED',
} as const

async function refusable<T>(job: Promise<T>): Promise<T> {
  try {
    return await job
  } catch (error) {
    if (!(error instanceof JobRefused)) throw error
    throw new TRPCError({ code: codes[error.reason], message: error.message, cause: error })
  }
}
