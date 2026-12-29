/** What the worker, the backend and the page all call the outcome of a sale. */

/** Why a rule leaves a sale out. It has the first that applies, in this order. */
export const saleReasons = [
  'excluded',
  'code',
  'price',
  'several_parcels',
  'partial',
  'window',
  'retired_parcel',
  'no_building_size',
] as const
export type SaleReason = (typeof saleReasons)[number]

/**
 * The rest are for sales that no rule left out: openavmkit flagged it, no group has its
 * parcel, or openavmkit dropped it without saying why, which isn't expected.
 */
export const saleStatuses = [...saleReasons, 'flagged', 'no_group', 'other', 'used'] as const
export type SaleStatus = (typeof saleStatuses)[number]

/**
 * With fewer used sales than this, a group's price index was often more than 10% off on
 * synthetic counties with a known trend. The worker has the same number.
 */
export const FEW_SALES_FOR_TIME_INDEX = 300
