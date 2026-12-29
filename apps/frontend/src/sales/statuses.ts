import type { SaleStatus } from '@model-runner/contracts'

/** What each outcome is called, for the funnel and for a sale. */
export const STATUS: Record<SaleStatus, string> = {
  excluded: 'Excluded by you',
  code: 'Sale code',
  price: 'No price above zero',
  several_parcels: 'Several parcels in one sale',
  partial: 'Only part of the parcel was sold',
  window: 'Outside the sales window',
  retired_parcel: 'The parcel no longer exists',
  no_building_size: 'No recorded building size',
  flagged: 'Flagged by the sales check',
  no_group: 'In no model group',
  other: 'Left out by openavmkit',
  used: 'Used',
}
