import { engines, type Engine } from '@model-runner/contracts'
import * as stylex from '@stylexjs/stylex'
import { useMutation, useQueryClient } from '@tanstack/react-query'
import { useRouteContext } from '@tanstack/react-router'
import { useState } from 'react'
import { askAgain } from '../api.ts'
import { ErrorAlert } from '../components/ErrorAlert.tsx'
import { table } from '../components/table.ts'
import { useProject } from '../projects/editor.ts'
import { StepFrame } from '../projects/StepFrame.tsx'
import { RunList } from '../runs/RunList.tsx'
import { MODELS, useRuns } from '../runs/useRuns.ts'

const ABOUT: Record<Engine, string> = {
  lightgbm: 'Many small decision trees. It finds patterns by itself, and is harder to explain.',
  mra: 'Multiple regression: each characteristic adds an amount to the value.',
  multi_mra: 'MRA with a regression of its own for each neighborhood.',
}

export function ModelsStep() {
  const { data: runs, error } = useRuns()
  return (
    <StepFrame step="models">
      <h2>Models for each group</h2>
      <dl>
        {engines.map((engine) => [
          <dt key={engine}>{MODELS[engine]}</dt>,
          <dd key={`${engine} about`}>{ABOUT[engine]}</dd>,
        ])}
        <dt>Ensemble</dt>
        <dd>
          The middle of the other models&apos; values. It gives a group its final values, unless the
          group has only one model.
        </dd>
      </dl>
      <Choices />
      <h2>Runs</h2>
      <p>
        A run keeps the settings it started with, so you can change the project while it works. You
        can also leave this page.
      </p>
      <RunModels isActive={runs?.some((run) => run.active) ?? true} />
      {error && <ErrorAlert error={error} />}
      {runs ? <RunList runs={runs} /> : !error && <p>Loading…</p>}
    </StepFrame>
  )
}

function Choices() {
  const { settings, edit } = useProject()
  const modeled = settings.groups.filter((group) => group.modeled)
  if (modeled.length === 0) return <p>No group is modeled yet. Choose one in Model groups.</p>
  const change = (id: string, engine: Engine, isChosen: boolean) =>
    edit((s) => ({
      ...s,
      groups: s.groups.map((group) =>
        group.id === id
          ? {
              ...group,
              // In the usual order, so that turning one off and on again changes nothing.
              engines: engines.filter((e) => (e === engine ? isChosen : group.engines.includes(e))),
            }
          : group,
      ),
    }))
  return (
    <table aria-label="Models for each group" {...stylex.props(table.table)}>
      <thead>
        <tr>
          <th scope="col" {...stylex.props(table.cell)}>
            Group
          </th>
          {engines.map((engine) => (
            <th key={engine} scope="col" {...stylex.props(table.cell)}>
              {MODELS[engine]}
            </th>
          ))}
          <th scope="col" {...stylex.props(table.cell)}>
            Final values from
          </th>
        </tr>
      </thead>
      <tbody>
        {modeled.map(({ id, name, engines: chosen }) => (
          <tr key={id}>
            <th scope="row" {...stylex.props(table.cell)}>
              {name}
            </th>
            {engines.map((engine) => (
              <td key={engine} {...stylex.props(table.cell)}>
                <input
                  type="checkbox"
                  aria-label={`${MODELS[engine]} for ${name}`}
                  checked={chosen.includes(engine)}
                  onChange={({ target }) => change(id, engine, target.checked)}
                />
              </td>
            ))}
            <td {...stylex.props(table.cell)}>
              {chosen.length > 1
                ? MODELS.ensemble
                : chosen[0]
                  ? MODELS[chosen[0]]
                  : 'Choose at least one'}
            </td>
          </tr>
        ))}
      </tbody>
    </table>
  )
}

function RunModels({ isActive }: { isActive: boolean }) {
  const { trpc } = useRouteContext({ from: '__root__' })
  const queryClient = useQueryClient()
  const { project, isSaved } = useProject()
  const { id: projectId, settingsVersion, mine } = project
  const [name, setName] = useState('')
  const start = useMutation(
    trpc.runs.start.mutationOptions({
      onSuccess: () => setName(''),
      onSettled: () => askAgain(queryClient, trpc.runs.list.queryFilter()),
    }),
  )
  if (!mine) return null
  return (
    <>
      <p>
        <label>
          Name (optional){' '}
          <input value={name} maxLength={120} onChange={({ target }) => setName(target.value)} />
        </label>{' '}
        <button
          type="button"
          disabled={!isSaved || isActive || start.isPending}
          onClick={() => start.mutate({ projectId, settingsVersion, name: name.trim() || null })}
        >
          Run models
        </button>
      </p>
      {start.error && <ErrorAlert error={start.error} />}
    </>
  )
}
