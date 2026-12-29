/** Parcels and sales of an imported dataset, for everyone signed in. */
import { MIN_SALES_TO_MODEL, modelGroup } from '@model-runner/contracts'
import { TRPCError } from '@trpc/server'
import { z } from 'zod'
import { UnknownField } from '../properties/index.ts'
import { fitsLinear, usualVariables } from '../properties/variables.ts'
import { SUGGEST_FIELDS, suggestGroups } from '../properties/suggest.ts'
import { ofProject, readyDataset, signedIn, t } from './procedures.ts'

const ofDataset = signedIn
  .input(z.object({ datasetId: z.uuid() }))
  .use(async ({ ctx, input, next }) =>
    next({ ctx: { ...ctx, dataset: await readyDataset(ctx.db, input.datasetId) } }),
  )

export const propertiesRouter = t.router({
  /** How many parcels and sales have each field. */
  completeness: ofDataset.query(({ ctx }) => ctx.properties.completeness(ctx.dataset)),

  /** A field's values, for choosing them in a rule. */
  values: ofDataset.input(z.object({ field: z.string() })).query(async ({ ctx, input }) => {
    try {
      return await ctx.properties.values(ctx.dataset, input.field)
    } catch (error) {
      if (!(error instanceof UnknownField)) throw error
      throw new TRPCError({ code: 'NOT_FOUND', message: error.message, cause: error })
    }
  }),

  /** What a map needs once: where the parcels are, and their IDs in the preview's order. */
  map: ofDataset.query(async ({ ctx }) => {
    const [bounds, parcelIds] = await Promise.all([
      ctx.properties.bounds(ctx.dataset),
      ctx.properties.parcelIds(ctx.dataset),
    ])
    return { bounds, parcelIds }
  }),

  parcel: ofDataset.input(z.object({ parcelId: z.string() })).query(async ({ ctx, input }) => {
    const found = await ctx.properties.parcel(ctx.dataset, input.parcelId)
    if (!found) throw new TRPCError({ code: 'NOT_FOUND', message: "This parcel doesn't exist." })
    return found
  }),

  /**
   * Where the project's groups put each parcel. The version is there so that a page asks
   * again after each save.
   */
  preview: ofProject
    .input(z.object({ settingsVersion: z.int() }))
    .query(async ({ ctx: { properties, dataset, settings, decisions } }) => {
      const { groups, ...rest } = await properties.preview(dataset, settings, decisions)
      // With the names and colors that go with these places, whatever the page has by now.
      const named = settings.groups.map(({ id, name, color }, i) => ({ id, name, color, ...groups[i]! }))
      return { ...rest, groups: named }
    }),

  /** What each modeled group's models can learn from, and what they usually do. */
  variables: ofProject
    .input(z.object({ settingsVersion: z.int() }))
    .query(async ({ ctx: { properties, dataset, settings, decisions } }) => {
      const byGroup = await properties.variables(dataset, settings, decisions)
      return settings.groups.flatMap(({ id, modeled }, i) => {
        const found = byGroup[i]!
        const variables = found.map(({ name, label, type, area, ...filled }) => ({
          name,
          label,
          type,
          area,
          has: filled.has,
          of: filled.of,
          values: filled.values,
          fitsLinear: fitsLinear({ type }, filled),
        }))
        return modeled ? [{ id, variables, usual: usualVariables(found) }] : []
      })
    }),

  /** Groups to start from. Those with too few sales to model start out not modeled. */
  suggestions: ofProject.query(async ({ ctx: { properties, dataset, settings, decisions } }) => {
    const known = SUGGEST_FIELDS.filter((name) => dataset.summary.fields.some((f) => f.name === name))
    const values = await Promise.all(
      known.map(async (name) => {
        const found = await properties.values(dataset, name)
        const texts = found.values.map(({ value }) => String(value))
        return [name, texts] as const
      }),
    )
    const groups = suggestGroups(new Map(values)).map((group) => modelGroup.parse(group))
    const counts = await properties.preview(dataset, { ...settings, groups }, decisions)
    return groups.map((group, i) => ({
      ...group,
      modeled: counts.groups[i]!.improvedSales >= MIN_SALES_TO_MODEL,
    }))
  }),
})
