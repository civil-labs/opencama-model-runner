import type { AppRouter } from '@model-runner/backend/api'
import type { ModelGroup } from '@model-runner/contracts'
import * as stylex from '@stylexjs/stylex'
import { keepPreviousData, useQuery } from '@tanstack/react-query'
import { useRouteContext } from '@tanstack/react-router'
import type { inferRouterOutputs } from '@trpc/server'
import { useLayoutEffect, useRef, useState } from 'react'
import { ErrorAlert } from '../components/ErrorAlert.tsx'
import { table } from '../components/table.ts'
import { count, percent } from '../format.ts'
import { useProject } from '../projects/editor.ts'
import { StepFrame } from '../projects/StepFrame.tsx'

type Found = inferRouterOutputs<AppRouter>['properties']['variables'][number]
type List = 'linear_variables' | 'ml_variables'

const styles = stylex.create({
  blank: { display: 'block', fontSize: '0.75rem' },
})

const isUndecided = ({ linear_variables, ml_variables }: ModelGroup) =>
  linear_variables.length === 0 && ml_variables.length === 0

const usual = ({ usual: { linear, ml } }: Found) => ({
  linear_variables: linear,
  ml_variables: ml,
})

export function VariablesStep() {
  const { trpc } = useRouteContext({ from: '__root__' })
  const { project, settings, edit } = useProject()
  const { id: projectId, settingsVersion, mine } = project
  const { data, error, isPlaceholderData } = useQuery(
    trpc.properties.variables.queryOptions(
      { projectId, settingsVersion },
      { placeholderData: keepPreviousData, staleTime: Infinity },
    ),
  )
  const modeled = settings.groups.filter((group) => group.modeled)
  const [chosen, setChosen] = useState('')
  const group = modeled.find(({ id }) => id === chosen) ?? modeled[0]

  // Groups that have no variables yet start with the usual ones, once. Clearing them is a choice.
  const hasStarted = useRef(false)
  // This runs before the page is shown, so nobody can confirm it without them.
  useLayoutEffect(() => {
    if (!data || isPlaceholderData || !mine || hasStarted.current) return
    hasStarted.current = true
    const start = new Map(data.map((found) => [found.id, usual(found)]))
    const isNew = (g: ModelGroup) => start.has(g.id) && isUndecided(g)
    if (!settings.groups.some(isNew)) return
    edit((s) => ({
      ...s,
      groups: s.groups.map((g) => (isNew(g) ? { ...g, ...start.get(g.id)! } : g)),
    }))
  }, [data, isPlaceholderData, mine, settings.groups, edit])

  const change = (id: string, changes: Partial<ModelGroup>) =>
    edit((s) => ({ ...s, groups: s.groups.map((g) => (g.id === id ? { ...g, ...changes } : g)) }))
  const found = data?.find(({ id }) => id === group?.id)
  const picker = modeled.length > 1 && (
    <p>
      <label>
        Group{' '}
        <select value={group?.id} onChange={({ target }) => setChosen(target.value)}>
          {modeled.map(({ id, name }) => (
            <option key={id} value={id}>
              {name}
            </option>
          ))}
        </select>
      </label>
    </p>
  )
  return (
    <StepFrame
      step="variables"
      before={picker}
      // Until then, new groups don't have their usual variables yet.
      isReady={data !== undefined && !isPlaceholderData}
    >
      <p>
        Each group has two lists: one for its linear models, MRA and Multi-MRA, and one for LightGBM,
        which learns by machine. Existing values and sale prices can&apos;t be chosen, because they
        would give the models the answer.
      </p>
      {modeled.length === 0 && <p>No group is modeled yet. Choose one in Model groups.</p>}
      {error && <ErrorAlert error={error} />}
      {group && !found && !error && <p>Loading…</p>}
      {group && found && (
        <>
          <Variables
            group={group}
            variables={found.variables}
            onChange={(changes) => change(group.id, changes)}
          />
          <p>
            <button type="button" onClick={() => change(group.id, usual(found))}>
              Use the usual ones
            </button>
          </p>
        </>
      )}
    </StepFrame>
  )
}

interface Props {
  group: ModelGroup
  variables: Found['variables']
  onChange: (changes: Partial<ModelGroup>) => void
}

function Variables({ group, variables, onChange }: Props) {
  const box = (list: List, name: string, about: string, isAllowed: boolean) => {
    const names = group[list]
    const isChosen = names.includes(name)
    return (
      <input
        type="checkbox"
        aria-label={about}
        checked={isChosen}
        // One that was chosen before it had blanks can still be taken out.
        disabled={!isAllowed && !isChosen}
        onChange={({ target }) =>
          onChange({
            [list]: target.checked ? [...names, name] : names.filter((other) => other !== name),
          })
        }
      />
    )
  }
  return (
    <table aria-label={`Variables for ${group.name}`} {...stylex.props(table.table)}>
      <thead>
        <tr>
          {['Characteristic', 'Complete', 'Different values', 'Linear', 'Machine learning'].map(
            (name, i) => (
              <th
                key={name}
                scope="col"
                {...stylex.props(table.cell, (i === 1 || i === 2) && table.number)}
              >
                {name}
              </th>
            ),
          )}
        </tr>
      </thead>
      <tbody>
        {variables.map(({ name, label, has, of, values, fitsLinear }) => (
          <tr key={name}>
            <th scope="row" {...stylex.props(table.cell)}>
              {label}
            </th>
            <td {...stylex.props(table.cell, table.number)}>{percent(has, of)}</td>
            <td {...stylex.props(table.cell, table.number)}>{count(values)}</td>
            <td {...stylex.props(table.cell)}>
              {box('linear_variables', name, `${label} in linear models`, fitsLinear)}
              {!fitsLinear && <span {...stylex.props(styles.blank)}>Has blanks</span>}
            </td>
            <td {...stylex.props(table.cell)}>
              {box('ml_variables', name, `${label} in machine learning`, true)}
            </td>
          </tr>
        ))}
      </tbody>
    </table>
  )
}
