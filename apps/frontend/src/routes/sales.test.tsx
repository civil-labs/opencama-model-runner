import type { ModelGroup, ProjectSettings } from '@model-runner/contracts'
import { fireEvent, screen, waitFor, within } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { withProject } from '../test/backend.ts'
import { open } from '../test/open.tsx'
import { exampleProject, PROJECT } from '../test/project.ts'
import { newGroup } from './GroupsStep.tsx'

afterEach(() => vi.unstubAllGlobals())

const { summary } = exampleProject.dataset
const group = (name: string, changes: Partial<ModelGroup> = {}): ModelGroup => ({
  ...newGroup([], summary.fields),
  id: name.toLowerCase(),
  name,
  conditions: [{ field: 'land_use', op: 'is_one_of', values: [name] }],
  ...changes,
})
const groups = [group('Houses'), group('Condos')]
const counts = {
  groups: [
    { id: 'houses', name: 'Houses', counts: { used: 300, code: 20, window: 5 } },
    { id: 'condos', name: 'Condos', counts: { used: 299 } },
  ],
  noGroup: { retired_parcel: 4 },
}
const codes = [
  { id: 'q', name: 'Q', description: 'Qualified', sales: 500 },
  { id: 'f', name: 'F', description: null, sales: 20 },
]

function openSales(changes: Partial<ProjectSettings> = {}, others = {}) {
  const api = withProject(
    {
      settings: { ...exampleProject.settings, groups, ...changes },
      dataset: {
        ...exampleProject.dataset,
        summary: { ...summary, transfer_codes: codes },
      },
    },
    { 'sales.counts': () => counts, ...others },
  )
  open(`/projects/${PROJECT}/sales`)
  return {
    ...api,
    last: () => (api.inputs('projects.save').at(-1) as { settings: ProjectSettings }).settings,
  }
}
const isSaved = () => waitFor(() => expect(screen.getByRole('status').textContent).toBe('Saved'))
const warning = (sales: number) => screen.queryByText(new RegExp(`has only ${sales} sales`))

describe('the Sales step', () => {
  it('marks codes as valid, invalid or ignored', async () => {
    const { last } = openSales()
    const mark = (name: string, value: string) =>
      fireEvent.change(screen.getByRole('combobox', { name: `Meaning of ${name}` }), {
        target: { value },
      })
    await screen.findByText('Q: Qualified')
    mark('Q', 'valid')
    mark('F', 'invalid')
    await isSaved()
    expect(last().sales).toMatchObject({ valid_codes: ['q'], invalid_codes: ['f'] })
    mark('Q', 'invalid')
    mark('F', 'ignored')
    await isSaved()
    expect(last().sales).toMatchObject({ valid_codes: [], invalid_codes: ['q'] })
  })

  it('changes the window, and asks for the counts again', async () => {
    const { last, inputs } = openSales()
    const from = await screen.findByLabelText(/Use sales from/)
    fireEvent.change(from, { target: { value: '2023-01-01' } })
    fireEvent.blur(from)
    await isSaved()
    expect(last().sales.window_start).toBe('2023-01-01')
    await waitFor(() =>
      expect(inputs('sales.counts')).toContainEqual({ projectId: PROJECT, settingsVersion: 2 }),
    )
  })

  it('counts the sales that each rule left out, by group', async () => {
    openSales()
    const funnel = within(await screen.findByRole('table', { name: 'Sales used and left out' }))
    const rows = funnel.getAllByRole('row').map((row) => [...row.children].map((c) => c.textContent))
    expect(rows).toEqual([
      ['', 'All', 'Houses', 'Condos', 'No group'],
      ['All sales', '628', '325', '299', '4'],
      ['Sale code', '20', '20', '0', '0'],
      ['Outside the sales window', '5', '5', '0', '0'],
      ['The parcel no longer exists', '4', '0', '0', '4'],
      ['Used', '599', '300', '299', '0'],
    ])
  })

  it('warns of too few sales to adjust prices, unless that is off', async () => {
    const { last } = openSales()
    await waitFor(() => expect(warning(299)).not.toBeNull())
    expect(warning(300)).toBeNull()
    fireEvent.click(screen.getByRole('checkbox', { name: 'Condos' }))
    expect(warning(299)).toBeNull()
    await isSaved()
    expect(last().groups.map((g) => g.time_adjustment)).toEqual([true, false])
  })
})
