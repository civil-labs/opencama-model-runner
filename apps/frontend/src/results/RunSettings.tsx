/** What a run ran with, to read. The project may have changed since. */
import { STANDARDS, type Condition, type ModelGroup } from '@model-runner/contracts'
import * as stylex from '@stylexjs/stylex'
import { count, day } from '../format.ts'
import { OPS } from '../groups/conditions.ts'
import { fieldLabel } from '../groups/labels.ts'
import { useProject } from '../projects/editor.ts'
import { MODELS } from '../runs/useRuns.ts'
import type { RunResult } from './useRun.ts'

const styles = stylex.create({
  value: { overflowWrap: 'anywhere' },
})
const date = (value: string) => day(`${value}T00:00:00Z`, 'UTC')

export function RunSettings({ run }: { run: RunResult }) {
  const { summary } = useProject().project.dataset
  const { settings, versions } = run
  const { valid_codes: valid, invalid_codes: invalid, window_start: from } = settings.sales
  const codes = new Map(summary.transfer_codes.map(({ id, name }) => [id, name]))
  const named = (ids: string[]) => ids.map((id) => codes.get(id) ?? id).join(', ') || 'None'
  const neighborhoods = summary.neighborhood_definitions.find(
    ({ id }) => id === settings.neighborhoods?.definition_id,
  )
  return (
    <details>
      <summary>The settings this run used</summary>
      <Facts
        facts={[
          ['Valuation date', date(settings.valuation_date)],
          ['Time zone', settings.time_zone],
          ['Neighborhoods', neighborhoods?.name ?? 'None'],
          ['Sales from', date(from)],
          ['Valid sale codes', named(valid)],
          ['Invalid sale codes', named(invalid)],
          ['Sales kept by hand', count(run.salesKept)],
          ['Sales excluded by hand', count(run.salesExcluded)],
          ...Object.entries(versions).map(
            ([name, version]) => [`Version of ${TOOLS[name] ?? name}`, version] as const,
          ),
        ]}
      />
      {settings.groups.map((group) => (
        <Group key={group.id} group={group} run={run} />
      ))}
    </details>
  )
}

const TOOLS: Record<string, string> = { model_runner: 'Model Runner' }

function Group({ group, run }: { group: ModelGroup; run: RunResult }) {
  const { fields } = useProject().project.dataset.summary
  const labels = new Map(run.variables.map(({ name, label }) => [name, label]))
  const variables = (names: string[]) =>
    names.map((name) => labels.get(name) ?? name).join(', ') || 'None'
  const rule = (condition: Condition) => {
    const field = fields.find(({ name }) => name === condition.field)
    if (!field) return condition.field
    const op = OPS[field.type].find(([name]) => name === condition.op)?.[1] ?? condition.op
    const value =
      'values' in condition
        ? condition.values.map((v) => (v === true ? 'yes' : v === false ? 'no' : v)).join(', ')
        : 'value' in condition
          ? count(condition.value)
          : ''
    return `${fieldLabel(field, run.settings.units)} ${op} ${value}`.trim()
  }
  const rules = group.conditions.map(rule).join(group.match === 'all' ? '; and ' : '; or ')
  return (
    <>
      <h3>{group.name}</h3>
      <Facts
        facts={[
          ['Parcels', rules],
          ...(group.modeled
            ? ([
                ['Models', group.engines.map((engine) => MODELS[engine]).join(', ')],
                ['Variables for linear models', variables(group.linear_variables)],
                ['Variables for machine learning', variables(group.ml_variables)],
                ['Prices adjusted for time', group.time_adjustment ? 'Yes' : 'No'],
                ['Property category', STANDARDS[group.category].name],
              ] as const)
            : ([['Models', 'Not modeled']] as const)),
        ]}
      />
    </>
  )
}

function Facts({ facts }: { facts: readonly (readonly [string, string])[] }) {
  return (
    <dl>
      {facts.map(([name, value]) => [
        <dt key={name}>{name}</dt>,
        <dd key={`${name} value`} {...stylex.props(styles.value)}>
          {value}
        </dd>,
      ])}
    </dl>
  )
}
