import type { ProjectSettings } from '@model-runner/contracts'
import { fireEvent, screen, waitFor, within } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { Run } from '../runs/useRuns.ts'
import { Refusal, withProject } from '../test/backend.ts'
import { open } from '../test/open.tsx'
import { exampleProject, PROJECT } from '../test/project.ts'
import { newGroup } from './GroupsStep.tsx'

afterEach(() => vi.unstubAllGlobals())

const { settings, dataset } = exampleProject
const groups = [
  { name: 'Houses', modeled: true },
  { name: 'Parks', modeled: false },
].map((group) => ({
  ...newGroup([], dataset.summary.fields),
  id: group.name.toLowerCase(),
  conditions: [{ field: 'land_use', op: 'is_one_of' as const, values: [group.name] }],
  ...group,
}))
const run = (changes: Partial<Run> = {}): Run => ({
  id: '0b6b7b1e-0000-4000-8000-00000000eeee',
  name: 'First',
  startedBy: 'Alex',
  state: 'succeeded',
  active: false,
  progress: null,
  error: null,
  createdAt: '2026-02-01T15:00:00.000Z',
  startedAt: '2026-02-01T15:00:00.000Z',
  finishedAt: '2026-02-01T15:02:05.000Z',
  isCurrent: true,
  ...changes,
})

function openModels(first: Run[] = [], others = {}, project = {}) {
  let runs = first
  const api = withProject(
    { settings: { ...settings, groups }, ...project },
    {
      'runs.list': () => runs,
      'runs.start': ({ name }: { name: string | null }) => {
        const progress = { stage: 'model', message: 'Training models', fraction: 0.4 }
        const active = { state: 'running', active: true, finishedAt: null } as const
        runs = [run({ id: 'new', name, progress, ...active }), ...runs]
      },
      'runs.cancel': () => {
        runs = runs.map((r) => ({ ...r, state: 'cancelled', active: false }))
      },
      ...others,
    },
  )
  open(`/projects/${PROJECT}/models`)
  return api
}
const button = (name: string) => screen.findByRole<HTMLButtonElement>('button', { name })
const row = async (name: string) => {
  const list = within(await screen.findByRole('table', { name: 'Runs' }))
  return list.getByRole('rowheader', { name }).closest('tr')!
}

describe('the Models step', () => {
  it('turns models off and on for each modeled group', async () => {
    const { inputs } = openModels()
    const box = await screen.findByRole('checkbox', { name: 'MRA for Houses' })
    expect(screen.queryByRole('checkbox', { name: 'MRA for Parks' })).toBeNull()
    const from = () => screen.getByRole('rowheader', { name: 'Houses' }).closest('tr')!.lastChild
    expect(from()!.textContent).toBe('Ensemble')
    fireEvent.click(box)
    fireEvent.click(screen.getByRole('checkbox', { name: 'LightGBM for Houses' }))
    expect(from()!.textContent).toBe('Multi-MRA')
    await waitFor(() => expect(inputs('projects.save')).toHaveLength(1))
    const [sent] = inputs('projects.save') as { settings: ProjectSettings }[]
    expect(sent!.settings.groups[0]!.engines).toEqual(['multi_mra'])
  })

  it('starts a run, follows it and cancels it', async () => {
    const { inputs } = openModels()
    const start = await button('Run models')
    await waitFor(() => expect(start.disabled).toBe(false))
    fireEvent.change(screen.getByRole('textbox', { name: /Name \(optional\)/ }), { target: { value: ' Trial ' } })
    fireEvent.click(start)
    const bar = await screen.findByRole<HTMLProgressElement>('progressbar', { name: 'Trial' })
    expect(bar.value).toBe(0.4)
    expect(screen.getByText('Training models')).toBeDefined()
    expect(start.disabled).toBe(true)
    expect(inputs('runs.start')).toEqual([{ projectId: PROJECT, settingsVersion: 1, name: 'Trial' }])
    fireEvent.click(await button('Cancel'))
    expect(await screen.findByText('Cancelled')).toBeDefined()
    expect(inputs('runs.cancel')).toEqual([{ projectId: PROJECT, runId: 'new' }])
  })

  it('says why a run was refused', async () => {
    openModels([], {
      'runs.start': () => {
        throw new Refusal(412, 'Confirm the Sales step.')
      },
    })
    const start = await button('Run models')
    await waitFor(() => expect(start.disabled).toBe(false))
    fireEvent.click(start)
    expect((await screen.findByRole('alert')).textContent).toContain('Confirm the Sales step.')
  })

  it('lists every run, with a link to the results of a finished one', async () => {
    const failed = { state: 'failed', error: 'Too few sales.', isCurrent: false } as const
    openModels([run(), run({ id: 'other', name: null, ...failed })])
    const first = await row('First')
    expect([...first.children].map((cell) => cell.textContent)).toEqual([
      'First',
      'Finished',
      'Alex',
      expect.stringContaining('2026'),
      '2:05',
      'As they are now',
    ])
    expect(within(first).getByRole('link').getAttribute('href')).toBe(
      `/projects/${PROJECT}/results?run=${run().id}`,
    )
    const second = await row('Unnamed run')
    expect(second.textContent).toContain('FailedToo few sales.')
    expect(within(second).queryByRole('link')).toBeNull()
  })

  it("can't be run or cancelled by others, who still see the runs", async () => {
    openModels([run({ state: 'running', active: true, finishedAt: null })], {}, { mine: false })
    await row('First')
    expect(screen.queryByRole('button', { name: 'Cancel' })).toBeNull()
    expect(screen.queryByRole('button', { name: 'Run models' })).toBeNull()
  })
})
