/** Which characteristics models can learn from, and which they start with. */
import { linearEngines, type ModelGroup, type ProjectSettings } from '@model-runner/contracts'
import type { DatasetField, DatasetSummary } from '../datasets/summary.ts'

export interface Variable {
  name: string
  label: string
  type: DatasetField['type']
  building: boolean
  area: boolean
  /** The prepared files' column that it's from. */
  column: string
}

export const NEIGHBORHOOD = 'neighborhood'
/** openavmkit works these out, by the valuation date. */
const AGES = [
  { name: 'bldg_age_years', label: 'Age', column: 'bldg_year_built' },
  { name: 'bldg_effective_age_years', label: 'Effective age', column: 'bldg_effective_year_built' },
]

/**
 * An office's own number that sounds like a value or a price would tell a model the answer.
 * Our own fields never hold one: existing values and prices aren't in the list of fields.
 */
const LEAKS = /(^|[^a-z])(price|value|valuation|assessed|assessment|appraised|appraisal|sale|sales|sold)([^a-z]|$)/i
const isLeak = ({ name, label, type }: DatasetField) =>
  type === 'number' && name.includes('_x_') && LEAKS.test(label.replace(/([a-z])([A-Z])/g, '$1 $2'))

/** Everything that can be chosen. */
export function variablesOf(
  summary: DatasetSummary,
  { neighborhoods }: Pick<ProjectSettings, 'neighborhoods'>,
): Variable[] {
  const fields = summary.fields.filter((field) => !isLeak(field))
  const ages = AGES.filter(({ column }) => fields.some(({ name }) => name === column))
  const definition = summary.neighborhood_definitions.find(
    ({ id }) => id === neighborhoods?.definition_id,
  )
  return [
    ...fields.map((field) => ({ ...field, column: field.name })),
    ...ages.map((age) => ({ ...age, type: 'number' as const, building: true, area: false })),
    ...(definition
      ? [
          {
            name: NEIGHBORHOOD,
            label: 'Neighborhood',
            type: 'text' as const,
            building: false,
            area: false,
            column: definition.column,
          },
        ]
      : []),
  ]
}

/** What a group's parcels have in a field, not counting the buildings of vacant land. */
export interface Filled {
  has: number
  of: number
  /** How many different values. */
  values: number
  /** How many used sales have none, as they were when sold. */
  blankSales: number
}

/**
 * openavmkit's linear models stop at a number with a blank. A blank text is a value of its
 * own to them, and a blank yes or no is a no.
 */
export const fitsLinear = ({ type }: Pick<Variable, 'type'>, { has, of, blankSales }: Filled) =>
  type !== 'number' || (has === of && blankSales === 0)

/** The usual fields that a group has, each with the ones to use in its place, the best first. */
const USUAL: readonly (readonly string[])[] = [
  ['bldg_area_sq_m'],
  ['land_area_sq_m'],
  ['bldg_effective_age_years', 'bldg_age_years'],
  ['bldg_quality_num', 'bldg_quality'],
  ['bldg_condition_num', 'bldg_condition'],
  ['bldg_rooms_bed'],
  ['bldg_rooms_bath_full'],
  ['bldg_rooms_bath_half'],
  [NEIGHBORHOOD],
]
const LOCATION = [['latitude'], ['longitude']]

export function usualVariables(variables: readonly (Variable & Filled)[]) {
  // One that's always the same teaches nothing.
  const useful = variables.filter(({ values }) => values > 1)
  const choose = (from: typeof useful, wanted: readonly (readonly string[])[]) =>
    wanted.flatMap((names) => {
      const found = names.flatMap((name) => from.filter((v) => v.name === name))
      const [best] = found.toSorted((a, b) => b.has - a.has)
      return best ? [best.name] : []
    })
  return {
    linear: choose(
      useful.filter((v) => fitsLinear(v, v)),
      USUAL,
    ),
    ml: choose(useful, [...USUAL, ...LOCATION]),
  }
}

/** Why a group's choices can't be modeled, whatever is in the fields. */
export function choicesProblem(group: ModelGroup, available: ReadonlySet<string>): string | null {
  const isLinear = (engine: string) => (linearEngines as readonly string[]).includes(engine)
  const has = (names: string[]) => names.some((name) => available.has(name))
  if (group.engines.length === 0) return `Choose at least one model for ${group.name}.`
  if (group.engines.some(isLinear) && !has(group.linear_variables)) {
    return `Choose at least one variable for the linear models of ${group.name}.`
  }
  if (group.engines.some((engine) => !isLinear(engine)) && !has(group.ml_variables)) {
    return `Choose at least one variable for the machine-learning model of ${group.name}.`
  }
  return null
}

/** Why models couldn't be run with the choices of any group, given what its parcels have. */
export function variablesProblem(
  groups: readonly ModelGroup[],
  found: readonly (readonly (Variable & Filled)[])[],
): string | null {
  for (const [i, group] of groups.entries()) {
    if (!group.modeled) continue
    const variables = found[i]!
    const problem = choicesProblem(group, new Set(variables.map(({ name }) => name)))
    if (problem) return problem
    const blank = variables.find(
      (v) => group.linear_variables.includes(v.name) && !fitsLinear(v, v),
    )
    if (blank) {
      return `Linear models can't use ${blank.label} for ${group.name}, because it has blanks.`
    }
  }
  return null
}
