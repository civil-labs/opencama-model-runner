import { anyUnpack, timestampDate, timestampFromDate } from '@bufbuild/protobuf/wkt'
import { ModelingDatasetSchema, State, type Operation } from '@civil-labs/civil-os-api'
import { Code, ConnectError } from '@connectrpc/connect'
import { TRPCError } from '@trpc/server'
import { eq, inArray } from 'drizzle-orm'
import { z } from 'zod'
import { bringIn } from '../datasets/index.ts'
import { tables } from '../db/index.ts'
import { signedIn, t } from './procedures.ts'

const PAGE = 50

/** civil-os's refusals, as something the page can show. */
const withCivilOs = signedIn.use(async ({ next }) => {
  const result = await next()
  if (result.ok) return result
  // tRPC gives this code to what nothing has explained yet.
  const { code, cause } = result.error
  if (code === 'INTERNAL_SERVER_ERROR' && cause instanceof ConnectError) throw explain(cause)
  return result
})

function explain(cause: ConnectError): TRPCError {
  const [code, message] = answers.get(cause.code) ?? [
    'BAD_GATEWAY' as const,
    "civil-os couldn't do this. Try again later.",
  ]
  return new TRPCError({ code, message, cause })
}

const answers = new Map<Code, [TRPCError['code'], string]>([
  // Not a 401: signing in again would give the same token, over and over.
  [
    Code.Unauthenticated,
    ['FORBIDDEN', "civil-os didn't accept your sign-in. It may not allow Model Runner."],
  ],
  [Code.PermissionDenied, ['FORBIDDEN', "civil-os doesn't let you do this."]],
  [Code.NotFound, ['NOT_FOUND', "civil-os doesn't have this any more."]],
  [Code.InvalidArgument, ['BAD_REQUEST', "civil-os didn't accept these choices."]],
  [Code.Unavailable, ['SERVICE_UNAVAILABLE', "civil-os can't do this right now."]],
])

const status = {
  id: tables.datasets.id,
  civilOsDatasetId: tables.datasets.civilOsDatasetId,
  status: tables.datasets.status,
  error: tables.datasets.error,
}

export const datasetsRouter = t.router({
  /** civil-os's datasets, newest first, and how far each has got here. */
  list: withCivilOs
    .input(z.object({ cursor: z.string().nullish() }).default({}))
    .query(async ({ ctx, input }) => {
      const { datasets, pageInfo } = await ctx.civilOs.datasets.listModelingDatasets({
        first: PAGE,
        ...(input.cursor && { after: input.cursor }),
      })
      const ids = datasets.map(({ id }) => id)
      const here = ids.length
        ? await ctx.db
            .select(status)
            .from(tables.datasets)
            .where(inArray(tables.datasets.civilOsDatasetId, ids))
        : []
      const byId = new Map(here.map(({ civilOsDatasetId, ...rest }) => [civilOsDatasetId, rest]))
      return {
        datasets: datasets.map((d) => ({
          civilOsDatasetId: d.id,
          legalAsOf: d.legalAsOf ? timestampDate(d.legalAsOf).toISOString() : null,
          salesSince: d.salesSince ? timestampDate(d.salesSince).toISOString() : null,
          createdAt: d.createTime ? timestampDate(d.createTime).toISOString() : null,
          hasValuation: d.valuationId !== undefined,
          here: byId.get(d.id) ?? null,
        })),
        next: pageInfo?.hasNextPage ? (pageInfo.endCursor ?? null) : null,
      }
    }),

  /** The office's valuations, newest first. A dataset can carry the values of one. */
  valuations: withCivilOs.query(async ({ ctx }) => {
    const { valuations } = await ctx.civilOs.valuations.getValuations({})
    return Object.values(valuations)
      .map(({ id, valuationTimestamp: time }) => ({
        id,
        valuedAt: time ? timestampDate(time).toISOString() : null,
      }))
      .sort((a, b) => (a.valuedAt ?? '') < (b.valuedAt ?? '') ? 1 : -1)
  }),

  /** Asks civil-os to make one. The page follows the operation. */
  request: withCivilOs
    .input(
      z.object({
        legalAsOf: z.iso.datetime({ offset: true }).optional(),
        salesSince: z.iso.datetime({ offset: true }),
        valuationId: z.uuid().optional(),
      }),
    )
    .mutation(async ({ ctx, input }) => {
      const time = (value: string) => timestampFromDate(new Date(value))
      try {
        const { operation } = await ctx.civilOs.datasets.createModelingDataset({
          salesSince: time(input.salesSince),
          ...(input.legalAsOf && { legalAsOf: time(input.legalAsOf) }),
          ...(input.valuationId && { valuationId: input.valuationId }),
        })
        return { operationId: operation!.id }
      } catch (error) {
        if (ConnectError.from(error).code !== Code.Unavailable) throw error
        throw new TRPCError({
          code: 'SERVICE_UNAVAILABLE',
          message:
            "This civil-os can't make datasets right now. It may be running without its job runner.",
          cause: error,
        })
      }
    }),

  operation: withCivilOs
    .input(z.object({ id: z.uuid() }))
    .query(async ({ ctx, input }) => {
      const { operation } = await ctx.civilOs.operations.getOperation({ id: input.id })
      return describe(operation!)
    }),

  /** Downloads and imports one, unless that's done or under way. */
  import: withCivilOs
    .input(z.object({ civilOsDatasetId: z.uuid() }))
    .mutation(async ({ ctx, input }) => {
      const { id } = await bringIn(ctx, ctx.civilOs, input.civilOsDatasetId, ctx.session.user.id)
      return { id }
    }),

  get: signedIn.input(z.object({ id: z.uuid() })).query(async ({ ctx, input }) => {
    const [found] = await ctx.db
      .select({ ...status, summary: tables.datasets.summary })
      .from(tables.datasets)
      .where(eq(tables.datasets.id, input.id))
    if (!found) throw new TRPCError({ code: 'NOT_FOUND', message: "This dataset doesn't exist." })
    return found
  }),
})

const states = {
  [State.UNSPECIFIED]: 'queued',
  [State.QUEUED]: 'queued',
  [State.RUNNING]: 'running',
  [State.SUCCEEDED]: 'succeeded',
  [State.FAILED]: 'failed',
  [State.CANCELLED]: 'cancelled',
} as const

function describe(operation: Operation) {
  const { result, progress } = operation
  const made =
    result.case === 'response' ? anyUnpack(result.value, ModelingDatasetSchema) : undefined
  return {
    state: states[operation.state],
    done: operation.done,
    progress: progress?.total ? Number(progress.done) / Number(progress.total) : null,
    civilOsDatasetId: made?.id ?? null,
  }
}
