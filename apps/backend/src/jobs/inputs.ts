import { createHash } from 'node:crypto'
import type { ProjectSettings } from '@model-runner/contracts'
import type { SaleDecisions } from '../db/schema.ts'

/**
 * A hash of all that a sales check's result depends on. When a project's differs
 * from its last check's, the check is out of date.
 *
 * Names, colors, variables and models are left out: changing them doesn't change
 * which sales are used.
 */
export function salesCheckInputs(settings: ProjectSettings, decisions: SaleDecisions): string {
  const { units, time_zone, valuation_date, neighborhoods, sales } = settings
  const groups = settings.groups.map(({ id, match, conditions, modeled, time_adjustment }) => ({
    id,
    match,
    conditions,
    modeled,
    time_adjustment,
  }))
  return hash({ units, time_zone, valuation_date, neighborhoods, sales, groups, decisions })
}

/** The same for a run of the models. A property category only says how figures are judged. */
export function runInputs(settings: ProjectSettings, decisions: SaleDecisions): string {
  const same = { name: null, color: null, category: null }
  const groups = settings.groups.map((group) => ({ ...group, ...same }))
  return hash({ ...settings, groups, decisions })
}

const hash = (value: unknown) => createHash('sha256').update(canonical(value)).digest('hex')

/** JSON with its keys in order. Postgres's jsonb doesn't keep the order they were saved in. */
function canonical(value: unknown): string {
  return JSON.stringify(value, (_, item: unknown) =>
    item && typeof item === 'object' && !Array.isArray(item)
      ? Object.fromEntries(Object.entries(item).sort(([a], [b]) => (a < b ? -1 : 1)))
      : item,
  )
}
