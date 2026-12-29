/** What a sales check found: the worker's check.json. */
import { z } from 'zod'

const count = z.int().nonnegative()
/** A figure and its 90% interval. The ends are null where there are too few sales for one. */
const figure = z
  .object({ value: z.number(), low: z.number().nullable(), high: z.number().nullable() })
  .nullable()

export const ratioStudy = z.object({
  sales: count,
  median: figure,
  cod: figure,
  prd: figure,
  prb: figure,
})
export type RatioStudy = z.infer<typeof ratioStudy>

export const salesCheck = z.object({
  groups: z.record(z.string(), z.object({ parcels: count, changed_since_sale: count })),
  /** By group and month, what a price is multiplied by to bring it to the valuation date. */
  time_index: z.record(
    z.string(),
    z.array(z.object({ month: z.string(), factor: z.number().positive() })),
  ),
  /** The existing values' ratio studies by group, or null if the dataset has no values. */
  evaluate: z.record(z.string(), ratioStudy.extend({ no_existing_value: count })).nullable(),
})
