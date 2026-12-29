/**
 * Model group rules and sale rules, as SQL. The worker applies the same ones when it
 * runs openavmkit (openavmkit_inputs.py and sale_rules.py), and a test compares them.
 */
import {
  NOT_VALUED,
  saleReasons,
  UNASSIGNED,
  type Condition,
  type ModelGroup,
  type ProjectSettings,
  type SaleReason,
} from '@model-runner/contracts'
import type { DatasetField, DatasetSummary } from '../datasets/summary.ts'
import type { SaleDecisions } from '../db/schema.ts'
import { column, type Parameters } from './duckdb.ts'

const SQFT_PER_SQM = 10.763910416709722

/** Building fields that are 0 on vacant land, and so aren't blank. */
const ZERO_WHEN_VACANT = new Set(['bldg_area_sq_m', 'bldg_count'])

export class UnknownField extends Error {}

export function fieldOf(summary: DatasetSummary, name: string): DatasetField {
  const field = summary.fields.find((f) => f.name === name)
  if (!field) throw new UnknownField(`This dataset has no field called "${name}".`)
  return field
}

/** A field's value for a rule, and whether it's blank. */
export function valueOf(field: DatasetField): { value: string; blank: string } {
  const name = column(field.name)
  const vacant = field.building && !ZERO_WHEN_VACANT.has(field.name)
  // A yes or no is never blank: openavmkit reads one that is as no.
  if (field.type === 'boolean') {
    return { value: `coalesce(${name}, false)`, blank: vacant ? 'is_vacant' : 'false' }
  }
  return { value: name, blank: vacant ? `(is_vacant or ${name} is null)` : `${name} is null` }
}

/** The place in the list of the first group that each parcel matches. */
export function groupOf(
  groups: readonly Pick<ModelGroup, 'match' | 'conditions'>[],
  units: ProjectSettings['units'],
  summary: DatasetSummary,
  parameters: Parameters,
): string {
  const cases = groups.map(({ match, conditions }, index) => {
    const rules = conditions.map((c) => `(${rule(c, units, summary, parameters)})`)
    return `when ${rules.join(match === 'all' ? ' and ' : ' or ')} then ${index}`
  })
  return `case when size_missing then ${NOT_VALUED} ${cases.join(' ')} else ${UNASSIGNED} end`
}

function rule(
  condition: Condition,
  units: ProjectSettings['units'],
  summary: DatasetSummary,
  parameters: Parameters,
): string {
  const field = fieldOf(summary, condition.field)
  const { value, blank } = valueOf(field)
  switch (condition.op) {
    case 'is_blank':
      return blank
    case 'is_not_blank':
      return `not ${blank}`
    case 'at_least':
    case 'at_most': {
      const converted =
        field.area && units === 'imperial' ? `${value} * ${parameters.add(SQFT_PER_SQM)}` : value
      const compare = condition.op === 'at_least' ? '>=' : '<='
      return `not ${blank} and ${converted} ${compare} ${parameters.add(condition.value)}`
    }
    // A blank isn't any of the values, so "isn't one of" matches it.
    case 'is_one_of':
    case 'is_not_one_of': {
      const chosen = `not ${blank} and ${value} in (${parameters.list(condition.values)})`
      return condition.op === 'is_one_of' ? chosen : `not (${chosen})`
    }
  }
}

/**
 * Why a sale is left out: the first reason that applies, or null if none does. It's for a
 * row of sales joined to its parcel's `place`, which is null if the parcel is gone.
 */
export function saleReason(
  settings: ProjectSettings,
  decisions: SaleDecisions,
  parameters: Parameters,
): string {
  const { valid_codes: valid, invalid_codes: invalid, window_start: start } = settings.sales
  const decided = (choice: string) => {
    const ids = Object.keys(decisions).filter((id) => decisions[id] === choice)
    return ids.length ? `sale_id in (${parameters.list(ids)})` : 'false'
  }
  const has = (codes: string[]) => `list_has_any(codes, [${parameters.list(codes)}]::varchar[])`
  const wrongCode = [
    ...(invalid.length ? [has(invalid)] : []),
    ...(valid.length ? [`not ${has(valid)}`] : []),
  ]
  const soldOn = `(sold_at at time zone ${parameters.add(settings.time_zone)})::date`
  const window = `${parameters.add(start)}::date and ${parameters.add(settings.valuation_date)}::date`
  const applies: Record<SaleReason, string> = {
    excluded: decided('exclude'),
    // Keep overrides the codes, and nothing after them.
    code: `(${wrongCode.join(' or ') || 'false'}) and not ${decided('keep')}`,
    price: 'price is null or price <= 0',
    several_parcels: 'parcel_count > 1',
    partial: 'share < 1',
    window: `${soldOn} not between ${window}`,
    retired_parcel: 'not parcel_is_live',
    // The parcel as it is now can also lack a size, and then it isn't valued.
    no_building_size: `size_missing or place = ${NOT_VALUED}`,
  }
  const cases = saleReasons.map((reason) => `when ${applies[reason]} then '${reason}'`)
  return `case ${cases.join(' ')} end`
}
