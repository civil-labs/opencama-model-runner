import type { ProjectSettings } from '@model-runner/contracts'
import { fireEvent, screen, waitFor, within } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { bandOf } from '../evaluate/bands.ts'
import { withProject } from '../test/backend.ts'
import { open } from '../test/open.tsx'
import { exampleProject, PROJECT } from '../test/project.ts'
import { newGroup } from './GroupsStep.tsx'

afterEach(() => vi.unstubAllGlobals())

const { settings, dataset } = exampleProject
const groups = ['Houses', 'Shops'].map((name) => ({
  ...newGroup([], dataset.summary.fields),
  id: name.toLowerCase(),
  name,
  conditions: [{ field: 'land_use', op: 'is_one_of' as const, values: [name] }],
}))
const figure = (value: number, low: number | null = null, high: number | null = null) => ({
  value,
  low,
  high,
})
const last = {
  id: '0b6b7b1e-0000-4000-8000-00000000cccc',
  startedAt: '2026-02-01T15:00:00.000Z',
  isCurrent: true,
  groups: {
    houses: { parcels: 9, changed_since_sale: 3 },
    shops: { parcels: 9, changed_since_sale: 0 },
  },
  time_index: {},
  evaluate: {
    houses: {
      sales: 137,
      median: figure(1.12, 1.07, 1.16),
      cod: figure(18, 11.7, 14.3),
      prd: figure(1.3, 1.01, 1.02),
      prb: figure(0.013, -0.044, 0.069),
      no_existing_value: 2,
    },
    shops: {
      sales: 4,
      median: figure(2),
      cod: figure(90),
      prd: null,
      prb: null,
      no_existing_value: 0,
    },
  },
}

function openEvaluate(check: unknown = last, project = {}) {
  const api = withProject(
    { settings: { ...settings, groups }, ...project },
    { 'sales.check': () => ({ last: check, job: null }), 'sales.ratios': () => [] },
  )
  open(`/projects/${PROJECT}/evaluate`)
  return api
}
const cells = async (name: string) => {
  const table = within(await screen.findByRole('table', { name: 'Existing values against prices' }))
  const row = table.getByRole('rowheader', { name: new RegExp(name) }).closest('tr')!
  return [...row.children].map((cell) => cell.textContent)
}

describe('the Evaluate step', () => {
  it("judges each figure but PRD against the group's category", async () => {
    const { inputs } = openEvaluate()
    expect(await cells('Houses')).toEqual([
      'Houses137 sales',
      '1.121.07 to 1.16✗ Missed(0.9 to 1.1)',
      '18.011.7 to 14.3✗ Missed(5 to 15)',
      '1.301.01 to 1.02',
      '0.013-0.044 to 0.069✓ Met(-0.05 to 0.05)',
    ])
    fireEvent.change(screen.getByRole('combobox', { name: 'Houses' }), {
      target: { value: 'commercial' },
    })
    expect((await cells('Houses'))[2]).toBe('18.011.7 to 14.3✓ Met(10 to 25)')
    await waitFor(() => expect(inputs('projects.save')).toHaveLength(1))
    const [sent] = inputs('projects.save') as { settings: ProjectSettings }[]
    expect(sent!.settings.groups.map(({ category }) => category)).toEqual([
      'commercial',
      'residential',
    ])
  })

  it("doesn't judge a group with fewer than five sales, and counts what was left out", async () => {
    openEvaluate()
    expect(await cells('Shops')).toEqual(['Shops4 sales, too few to judge', '2.00', '90.0', '–', '–'])
    expect(screen.getByText('Houses: 2 with a building of no recorded value')).toBeDefined()
    expect(screen.getByText('Houses: 3 built on or cleared since the sale')).toBeDefined()
  })

  it('says why there is nothing to show, or that it is old', async () => {
    openEvaluate(last, {
      dataset: { ...dataset, summary: { ...dataset.summary, has_valuation: false } },
    })
    expect(await screen.findByText(/made without a valuation/)).toBeDefined()
  })

  it('needs a sales check', async () => {
    openEvaluate(null)
    expect((await screen.findByRole('link', { name: 'Check sales' })).getAttribute('href')).toBe(
      `/projects/${PROJECT}/sales`,
    )
  })

  it('warns when the check is out of date', async () => {
    openEvaluate({ ...last, isCurrent: false })
    expect(await screen.findByText(/out-of-date sales check/)).toBeDefined()
  })
})

it('puts ratios in bands', () => {
  const labels = [0.79, 0.8, 0.9, 1.1, 1.11, 1.2].map((ratio) => bandOf(ratio).label)
  expect(labels).toEqual([
    'Under 0.80: valued too low',
    '0.80 to 0.90',
    '0.90 to 1.10',
    '0.90 to 1.10',
    '1.10 to 1.20',
    'Over 1.20: valued too high',
  ])
})
