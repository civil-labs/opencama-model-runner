import { fireEvent, screen, waitFor, within } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { RunResult } from '../results/useRun.ts'
import { bandFor, valueBands } from '../results/valueBands.ts'
import type { Run } from '../runs/useRuns.ts'
import { withProject } from '../test/backend.ts'
import { open } from '../test/open.tsx'
import { exampleProject, PROJECT } from '../test/project.ts'
import { newGroup } from './GroupsStep.tsx'

// WebGL isn't there in tests. This one shows the colors, and a click on each parcel.
vi.mock('../map/ParcelMap.tsx', () => ({
  ParcelMap: (props: {
    colors: ReadonlyMap<string, string>
    legend?: { label: string; count?: number }[]
    onSelect: (id: string) => void
  }) => (
    <div>
      <p>Legend: {props.legend?.map((entry) => `${entry.label} (${entry.count ?? '-'})`).join('; ')}</p>
      {[...props.colors].map(([id, color]) => (
        <button key={id} type="button" onClick={() => props.onSelect(id)}>
          {id} {color}
        </button>
      ))}
    </div>
  ),
}))
afterEach(() => vi.unstubAllGlobals())

const { settings, dataset } = exampleProject
const [RUN, OLDER] = ['0b6b7b1e-0000-4000-8000-000000000001', '0b6b7b1e-0000-4000-8000-000000000002']
const listed = (id: string, changes: Partial<Run> = {}): Run => ({
  id,
  name: id === RUN ? 'Latest' : null,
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
const groups = ['Houses', 'Shops'].map((name) => ({
  ...newGroup([], dataset.summary.fields),
  id: name.toLowerCase(),
  name,
  modeled: true,
  engines: ['lightgbm' as const, 'mra' as const],
  linear_variables: ['bldg_age_years'],
  conditions: [{ field: 'land_use', op: 'is_one_of' as const, values: [name] }],
}))
const study = (median: number) => ({
  sales: 80,
  median: { value: median, low: null, high: null },
  cod: { value: 9, low: null, high: null },
  prd: null,
  prb: null,
})
const result = (id: string): RunResult => ({
  id,
  name: 'Latest',
  startedBy: 'Alex',
  createdAt: '2026-02-01T15:00:00.000Z',
  settings: { ...settings, groups },
  salesKept: 2,
  salesExcluded: 1,
  versions: { model_runner: '0.1.0' },
  valuedParcels: 1995,
  variables: [{ name: 'bldg_age_years', label: 'Age' }],
  groups: [
    {
      id: 'houses',
      name: 'Houses',
      category: 'residential',
      finalModel: 'ensemble',
      studies: [
        { model: 'existing', study: study(0.8) },
        { model: 'ensemble', study: study(1) },
        { model: 'mra', study: { ...study(1.02), sales: 78 } },
        { model: 'lightgbm', study: study(1.01) },
      ],
    },
    { id: 'shops', name: 'Shops', category: 'commercial', finalModel: null, studies: [] },
  ],
})

function openResults(runs = [listed(RUN), listed(OLDER)], search = '', project = {}) {
  const parcelIds = ['a', 'b', 'c', 'd']
  const api = withProject(project, {
    'runs.list': () => runs,
    'runs.get': ({ runId }: { runId: string }) => result(runId),
    'runs.values': ({ measure }: { measure: string }) => ({
      places: [0, 0, 0, -1],
      values: measure === 'total' ? [100_000, 200_000, 300_000, null] : [1076.391, 2200, null, null],
    }),
    'runs.parcel': () => ({
      group: 'houses',
      models: [
        { model: 'mra', value: 190_000 },
        { model: 'ensemble', value: 200_000 },
      ],
      existing: 150_000,
      sales: [
        { soldOn: '2025-03-04', price: 180_000, adjustedPrice: 195_000 },
        { soldOn: '2019-03-04', price: 1, adjustedPrice: null },
      ],
    }),
    'properties.map': () => ({ bounds: [0, 0, 1, 1], parcelIds }),
    'properties.parcel': () => ({
      address: '1 Example Street',
      box: null,
      values: [{ field: 'land_use', value: 'House' }],
    }),
  })
  open(`/projects/${PROJECT}/results${search}`)
  return api
}

describe('the Results step', () => {
  it('compares each model with the existing values, by group', async () => {
    openResults()
    const table = await screen.findByRole('table', { name: 'How the models did on Houses' })
    const rows = within(table).getAllByRole('row').slice(1)
    expect(rows.map((row) => [...row.children].slice(0, 2).map((cell) => cell.textContent))).toEqual([
      ['LightGBM80 sales', '1.01✓ Met(0.9 to 1.1)'],
      ['MRA78 sales', '1.02✓ Met(0.9 to 1.1)'],
      ['Ensemble (final values)80 sales', '1.00✓ Met(0.9 to 1.1)'],
      ['Existing values80 sales', '0.80✗ Missed(0.9 to 1.1)'],
    ])
    expect(screen.getByText('MRA: the figures leave out 2 of the 80 sales, with no value above zero.')).toBeDefined()
    expect(within(screen.getByRole('region', { name: 'Shops' })).getByText(/too few sales/)).toBeDefined()
  })

  it('colors parcels by value, or by value for their size in the units of the project', async () => {
    openResults()
    expect(await screen.findByText(/^Legend: .*\$300,000 or more \(1\).*no value \(-\)$/)).toBeDefined()
    expect(screen.getAllByRole('button', { name: /^[a-d] #/ })).toHaveLength(3)
    fireEvent.change(screen.getByRole('combobox', { name: 'Color by' }), { target: { value: 'building' } })
    // Per square meter, over the square feet in one.
    expect(await screen.findByText(/^Legend: .*\$204 or more \(1\)/)).toBeDefined()
    fireEvent.change(screen.getByRole('combobox', { name: 'Group' }), { target: { value: 'shops' } })
    await waitFor(() => expect(screen.queryAllByRole('button', { name: /^[a-d] #/ })).toEqual([]))
  })

  it('shows what the run made of a parcel', async () => {
    openResults()
    fireEvent.click(await screen.findByRole('button', { name: /^b #/ }))
    const panel = await screen.findByRole('region', { name: 'Chosen parcel' })
    const facts = [...panel.querySelectorAll('dt')].map((dt) => [dt.textContent, dt.nextSibling!.textContent])
    expect(facts).toEqual([
      ['Group', 'Houses'],
      ['Value', '$200,000'],
      ['Existing value', '$150,000'],
      ['MRA', '$190,000'],
      ['Land use', 'House'],
    ])
    const sales = within(panel).getAllByRole('row').slice(1)
    expect(sales.map((row) => row.lastChild!.textContent)).toEqual(['$195,000', 'Not used'])
  })

  it('has downloads, and the settings that the run used', async () => {
    openResults()
    const csv = await screen.findByRole('link', { name: 'CSV' })
    expect(csv.getAttribute('href')).toBe(`/api/runs/${RUN}/values.csv`)
    expect(screen.getByRole('link', { name: 'Parquet' }).getAttribute('href')).toContain('.parquet')
    const about = screen.getByText('The settings this run used').closest('details')!
    expect(about.textContent).toContain('Land use is one of Houses')
    expect(about.textContent).toContain('Variables for linear modelsAge')
    expect(within(about).queryByRole('textbox')).toBeNull()
  })

  it('shows the run that was asked for, and says when the project has changed', async () => {
    const { inputs } = openResults([listed(RUN), listed(OLDER, { isCurrent: false })], `?run=${OLDER}`)
    expect(await screen.findByText(/project has changed since/)).toBeDefined()
    expect(inputs('runs.get')).toEqual([{ projectId: PROJECT, runId: OLDER }])
    // Anyone can choose what to look at.
    const picker = screen.getByRole('combobox', { name: 'Run' })
    fireEvent.change(picker, { target: { value: RUN } })
    await waitFor(() => expect(screen.queryByText(/project has changed since/)).toBeNull())
    expect(inputs('runs.get')).toContainEqual({ projectId: PROJECT, runId: RUN })
  })

  it('needs a finished run', async () => {
    openResults([listed(RUN, { state: 'failed' })])
    const link = await screen.findByRole('link', { name: 'Run the models' })
    expect(link.getAttribute('href')).toBe(`/projects/${PROJECT}/models`)
  })
})

describe('value bands', () => {
  const show = (value: number) => String(value)
  it('have about as many parcels each', () => {
    const values = Array.from({ length: 1000 }, (_, i) => (i + 1) ** 2)
    const bands = valueBands(values, show)
    const counts = bands.map((band) => values.filter((v) => bandFor(bands, v) === band).length)
    expect(counts).toHaveLength(5)
    for (const count of counts) expect(Math.abs(count - 200)).toBeLessThan(10)
  })
  it('are fewer when parcels share values', () => {
    expect(valueBands([], show)).toEqual([])
    expect(valueBands([5, 5, 5], show).map(({ label }) => label)).toEqual(['5'])
    const bands = valueBands([1, 1, 1, 1, 9], show)
    expect(bands.map(({ label }) => label)).toEqual(['Under 9', '9 or more'])
    expect(bandFor(bands, 9).label).toBe('9 or more')
  })
})
