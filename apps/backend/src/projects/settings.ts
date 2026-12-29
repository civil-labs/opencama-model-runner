/** What a project's settings start as, and what a change to them means. */
import { isDeepStrictEqual } from 'node:util'
import {
  defaultWindowStart,
  type Condition,
  type ModelGroup,
  type ProjectSettings,
  type Step,
} from '@model-runner/contracts'
import { NEIGHBORHOOD, variablesOf } from '../properties/variables.ts'
import type { DatasetField, DatasetSummary } from '../datasets/summary.ts'

export function newSettings(
  dataset: { legalAsOf: Date; summary: DatasetSummary },
  timeZone: string,
): ProjectSettings {
  const [definition] = dataset.summary.neighborhood_definitions
  const valuationDate = dateIn(timeZone, dataset.legalAsOf)
  return {
    version: 1,
    units: 'imperial',
    time_zone: timeZone,
    valuation_date: valuationDate,
    neighborhoods: definition ? { source: 'legal', definition_id: definition.id } : null,
    groups: [],
    sales: {
      valid_codes: [],
      invalid_codes: [],
      window_start: defaultWindowStart(valuationDate),
    },
    tuning_trials: 50,
  }
}

/** The date somewhere, as 2026-01-31. */
function dateIn(timeZone: string, time: Date): string {
  // Sweden writes dates this way.
  return new Intl.DateTimeFormat('sv-SE', { timeZone, dateStyle: 'short' }).format(time)
}

/** Which settings each step changes, in the steps' order. */
const parts: [Step, (settings: ProjectSettings) => unknown][] = [
  ['data', (s) => [s.units, s.time_zone, s.valuation_date, s.neighborhoods]],
  [
    'groups',
    eachGroup((g) => [g.id, g.name, g.color, g.match, g.conditions, g.modeled]),
  ],
  ['sales', (s) => [s.sales, eachGroup((g) => g.time_adjustment)(s)]],
  ['evaluate', eachGroup((g) => g.category)],
  ['variables', eachGroup((g) => [g.linear_variables, g.ml_variables])],
  ['models', (s) => [s.tuning_trials, eachGroup((g) => g.engines)(s)]],
]

function eachGroup(part: (group: ModelGroup) => unknown) {
  return ({ groups }: ProjectSettings): unknown => groups.map(part)
}

/** The first step with something different, or null if nothing is. */
export function changedStep(before: ProjectSettings, after: ProjectSettings): Step | null {
  const found = parts.find(([, part]) => !isDeepStrictEqual(part(before), part(after)))
  return found?.[0] ?? null
}

/**
 * What's wrong with settings for this dataset, as something to show. The worker
 * would fail on these, partway through a job.
 */
export function problemWith(settings: ProjectSettings, summary: DatasetSummary): string | null {
  const definition = settings.neighborhoods?.definition_id
  if (definition && !summary.neighborhood_definitions.some(({ id }) => id === definition)) {
    return "This dataset doesn't have those neighborhoods."
  }
  const fields = new Map(summary.fields.map((field) => [field.name, field]))
  for (const group of settings.groups) {
    const wrong = group.conditions.find((c) => !fits(c, fields.get(c.field)))
    if (wrong) return `A rule of ${group.name} doesn't fit this dataset's "${wrong.field}".`
  }
  // Neighborhoods can be turned off after they were chosen. Then nothing uses them.
  const allowed = new Set([NEIGHBORHOOD, ...variablesOf(summary, settings).map((v) => v.name)])
  for (const { name, linear_variables, ml_variables } of settings.groups) {
    const wrong = [...linear_variables, ...ml_variables].find((v) => !allowed.has(v))
    if (wrong) return `The models of ${name} can't learn from "${wrong}".`
  }
  return null
}

function fits(condition: Condition, field: DatasetField | undefined): boolean {
  if (!field) return false
  if ('value' in condition) return field.type === 'number'
  if (!('values' in condition)) return true
  const type = { number: null, text: 'string', boolean: 'boolean' }[field.type]
  return condition.values.every((value) => typeof value === type)
}
