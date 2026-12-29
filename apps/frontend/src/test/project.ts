import type { DatasetField, Project } from '../projects/editor.ts'

export const PROJECT = '0b6b7b1e-0000-4000-8000-00000000abcd'
export const DATASET = '0b6b7b1e-0000-4000-8000-00000000dada'

const field = (name: string, label: string, type: DatasetField['type']): DatasetField => ({
  name,
  label,
  type,
  building: name.startsWith('bldg_'),
  area: name.endsWith('_sq_m'),
})

export const exampleProject: Project = {
  id: PROJECT,
  name: 'Example county',
  owner: 'Alex',
  mine: true,
  settingsVersion: 1,
  acceptedSteps: [],
  settings: {
    version: 1,
    units: 'imperial',
    time_zone: 'America/New_York',
    valuation_date: '2026-01-01',
    neighborhoods: { source: 'legal', definition_id: 'assessor' },
    groups: [],
    sales: { valid_codes: [], invalid_codes: [], window_start: '2021-01-01' },
    tuning_trials: 50,
  },
  dataset: {
    id: DATASET,
    legalAsOf: '2026-01-01T05:00:00.000Z',
    summary: {
      legal_as_of: '2026-01-01T05:00:00Z',
      sales_since: '2020-01-01T05:00:00Z',
      has_valuation: true,
      counts: { parcels: 1995, buildings: 2224, sales: 1006 },
      problems: {
        no_shape: 5,
        no_land_area: 0,
        no_neighborhood: 0,
        no_building_size: 1,
        sale_without_parcel: 0,
        sale_of_retired_parcel: 0,
      },
      fields: [
        field('land_use', 'Land use', 'text'),
        field('land_area_sq_m', 'Land area', 'number'),
        field('is_vacant', 'Vacant', 'boolean'),
        field('bldg_type', 'Building type', 'text'),
      ],
      neighborhood_definitions: [{ id: 'assessor', name: 'Assessor', column: 'neighborhood_a' }],
      transfer_codes: [],
    },
  },
}
