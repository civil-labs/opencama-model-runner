/** What the worker found in a dataset when it imported it: its dataset.json. */
import { z } from 'zod'

const count = z.int().nonnegative()

export const datasetSummary = z.object({
  legal_as_of: z.string(),
  sales_since: z.string(),
  has_valuation: z.boolean(),
  counts: z.object({ parcels: count, buildings: count, sales: count }),
  problems: z.object({
    no_shape: count,
    no_land_area: count,
    no_neighborhood: count,
    no_building_size: count,
    sale_without_parcel: count,
    sale_of_retired_parcel: count,
  }),
  /** The characteristics that rules can test and models can learn from. */
  fields: z.array(
    z.object({
      /** Its column in the prepared files. */
      name: z.string(),
      label: z.string(),
      type: z.enum(['number', 'text', 'boolean']),
      /** Whether it's about the building, so vacant land has none. */
      building: z.boolean(),
      /** Whether it's in square meters. */
      area: z.boolean(),
    }),
  ),
  neighborhood_definitions: z.array(
    z.object({ id: z.string(), name: z.string(), column: z.string() }),
  ),
  transfer_codes: z.array(
    z.object({
      id: z.string(),
      name: z.string(),
      description: z.string().nullable(),
      sales: count,
    }),
  ),
})
export type DatasetSummary = z.infer<typeof datasetSummary>
export type DatasetField = DatasetSummary['fields'][number]
