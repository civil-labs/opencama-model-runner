/**
 * A project's settings: everything a run needs besides its dataset and the
 * user's decisions on sales. The worker has the same rules in Pydantic
 * (apps/worker/src/model_runner_worker/project.py). Both are tested on
 * the examples in this package, and `pnpm schema:export` gives the worker the
 * schema.
 */
import { z } from 'zod'

export const SETTINGS_VERSION = 1

export const engines = ['lightgbm', 'mra', 'multi_mra'] as const
export const linearEngines = ['mra', 'multi_mra'] as const satisfies readonly Engine[]
export type Engine = (typeof engines)[number]

/** The IAAO's property categories, each with ranges of its own for ratio studies. */
export const categories = [
  'residential',
  'residential_homogeneous',
  'residential_rural',
  'apartments',
  'commercial',
  'vacant',
  'agricultural',
] as const

const date = z.iso.date()

export const condition = z.discriminatedUnion('op', [
  z.strictObject({
    field: z.string(),
    op: z.enum(['is_one_of', 'is_not_one_of']),
    values: z.array(z.union([z.string(), z.boolean()])).min(1, 'Choose at least one value.'),
  }),
  z.strictObject({
    field: z.string(),
    op: z.enum(['at_least', 'at_most']),
    value: z.number('Enter a number.'),
  }),
  z.strictObject({ field: z.string(), op: z.enum(['is_blank', 'is_not_blank']) }),
])
export type Condition = z.infer<typeof condition>

export const modelGroup = z.strictObject({
  id: z.string().regex(/^[a-z][a-z0-9_]{0,39}$/),
  name: z.string().min(1, 'Give the group a name.').max(80),
  color: z.string().regex(/^#[0-9a-f]{6}$/),
  match: z.enum(['all', 'any']).default('all'),
  conditions: z.array(condition).min(1, 'Add at least one rule.'),
  /** "Model this group": a group left out keeps its parcels, and they get no value. */
  modeled: z.boolean().default(true),
  linear_variables: z.array(z.string()).default([]),
  ml_variables: z.array(z.string()).default([]),
  engines: z.array(z.enum(engines)).default([...engines]),
  /** Whether sale prices are brought to the valuation date. */
  time_adjustment: z.boolean().default(true),
  category: z.enum(categories).default('residential'),
})
export type ModelGroup = z.infer<typeof modelGroup>

const fields = z.strictObject({
  version: z.literal(SETTINGS_VERSION).default(SETTINGS_VERSION),
  units: z.enum(['imperial', 'metric']).default('imperial'),
  time_zone: z.string(),
  valuation_date: date,
  neighborhoods: z
    .strictObject({
      /** Only legal neighborhoods for now (docs/neighborhood-sets). */
      source: z.literal('legal').default('legal'),
      definition_id: z.string(),
    })
    .nullable(),
  groups: z.array(modelGroup),
  sales: z.strictObject({
    valid_codes: z.array(z.string()).default([]),
    invalid_codes: z.array(z.string()).default([]),
    window_start: date,
  }),
  tuning_trials: z.int().min(1).max(500).default(50),
})

function isTimeZone(name: string): boolean {
  try {
    new Intl.DateTimeFormat('en', { timeZone: name })
    return true
  } catch {
    return false
  }
}

type Fields = z.infer<typeof fields>

/** The rules that JSON Schema can't express. Pydantic has them too. */
function consistent(settings: Fields, context: z.core.$RefinementCtx<Fields>): void {
  const problem = (message: string, ...path: (string | number)[]) => {
    context.addIssue({ code: 'custom', message, path })
  }
  if (!isTimeZone(settings.time_zone)) problem("This isn't a time zone.", 'time_zone')
  const ids = settings.groups.map((group) => group.id)
  if (new Set(ids).size !== ids.length) {
    problem('Two model groups have the same ID.', 'groups')
  }
  const invalid = new Set(settings.sales.invalid_codes)
  if (settings.sales.valid_codes.some((code) => invalid.has(code))) {
    problem("A sale code can't be both valid and invalid.", 'sales')
  }
  if (settings.sales.window_start >= settings.valuation_date) {
    problem('The sales window must start before the valuation date.', 'sales', 'window_start')
  }
}

/** What a project saves. It can have no groups yet. */
export const projectSettings = fields.superRefine(consistent)
export type ProjectSettings = z.infer<typeof projectSettings>

/** What a job runs with, which is what the worker accepts. */
const runnable = fields.extend({ groups: z.array(modelGroup).min(1) })
export const runnableSettings = runnable.superRefine(consistent)

export function settingsJsonSchema(): object {
  return z.toJSONSchema(runnable, { io: 'input', target: 'draft-2020-12' })
}

/** Five years before the valuation date, which is how far back sales are used by default. */
export function defaultWindowStart(valuationDate: string): string {
  const start = new Date(valuationDate)
  start.setUTCFullYear(start.getUTCFullYear() - 5)
  return start.toISOString().slice(0, 10)
}
