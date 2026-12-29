/** Parcels and sales of an imported dataset, for everyone signed in. */
import { z } from 'zod'
import { readyDataset, signedIn, t } from './procedures.ts'

const ofDataset = signedIn
  .input(z.object({ datasetId: z.uuid() }))
  .use(async ({ ctx, input, next }) =>
    next({ ctx: { ...ctx, dataset: await readyDataset(ctx.db, input.datasetId) } }),
  )

export const propertiesRouter = t.router({
  /** How many parcels and sales have each field. */
  completeness: ofDataset.query(({ ctx }) => ctx.properties.completeness(ctx.dataset)),
})
