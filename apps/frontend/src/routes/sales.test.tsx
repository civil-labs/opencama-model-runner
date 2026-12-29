import type { ModelGroup, ProjectSettings } from '@model-runner/contracts'
import { fireEvent, screen, waitFor, within } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { withProject } from '../test/backend.ts'
import { open } from '../test/open.tsx'
import { exampleProject, PROJECT } from '../test/project.ts'
import { ticksFor } from '../charts/IndexChart.tsx'
import type { SalesCheck } from '../sales/useSalesCheck.ts'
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
      expect(inputs('sales.counts')).toContainEqual({
        projectId: PROJECT,
        settingsVersion: 2,
        checkId: null,
      }),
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

  const lastCheck: NonNullable<SalesCheck['last']> = {
    id: '0b6b7b1e-0000-4000-8000-00000000cccc',
    startedAt: '2026-02-01T15:00:00.000Z',
    isCurrent: true,
    groups: {},
    time_index: {
      houses: [
        { month: '2021-01', factor: 1.25 },
        { month: '2025-12', factor: 1 },
      ],
    },
    evaluate: null,
  }

  it('starts a check, follows it, and shows what changed when it ends', async () => {
    let polls = 0
    let job: SalesCheck['job'] = null
    let last: SalesCheck['last'] = null
    const { inputs } = openSales(
      {},
      {
        'sales.startCheck': () => {
          job = { state: 'queued', active: true, progress: null, error: null, startedAt: null }
        },
        'sales.check': () => {
          if (job?.active && (polls += 1) > 1) {
            job = { ...job, state: 'succeeded', active: false }
            last = lastCheck
          }
          return { last, job }
        },
      },
    )
    expect(await screen.findByText("Sales haven't been checked yet.")).toBeDefined()
    fireEvent.click(screen.getByRole('button', { name: 'Check sales' }))
    expect(await screen.findByText('Waiting for its turn')).toBeDefined()
    expect(await screen.findByText(/^Up to date/, {}, { timeout: 3000 })).toBeDefined()
    expect(inputs('sales.startCheck')).toEqual([{ projectId: PROJECT }])
    await waitFor(() =>
      expect(inputs('sales.counts')).toContainEqual({
        projectId: PROJECT,
        settingsVersion: 1,
        checkId: lastCheck.id,
      }),
    )
    // A price then was worth 80% of one at the valuation date.
    expect(screen.getByRole('img', { name: /Houses: prices were 80% .* in Jan 2021/ })).toBeDefined()
    expect(screen.queryByRole('img', { name: /Condos: prices/ })).toBeNull()
  })

  it("says when a group's prices couldn't be adjusted, instead of that they may be off", async () => {
    const last = { ...lastCheck, time_index: { condos: [] } }
    openSales({}, { 'sales.check': () => ({ last, job: null }) })
    expect(await screen.findByText(/couldn't work out a price index/)).toBeDefined()
    expect(warning(299)).toBeNull()
  })

  it('says when the last check is out of date, or failed', async () => {
    const job = { active: false, progress: null, startedAt: null }
    openSales(
      {},
      {
        'sales.check': () => ({
          last: { ...lastCheck, isCurrent: false },
          job: { ...job, state: 'failed', error: 'It ran out of memory.' },
        }),
      },
    )
    expect(await screen.findByText(/Out of date/)).toBeDefined()
    expect(screen.getByRole('alert').textContent).toContain('It ran out of memory.')
  })

  const sale = {
    id: '0b6b7b1e-0000-4000-8000-00000000aaaa',
    parcelId: 'p1',
    address: '1 Main St',
    soldOn: '2024-05-01',
    price: 250_000,
    adjustedPrice: null,
    parcels: 1,
    codes: ['q'],
    flags: ['Its price only looks odd.'],
    status: 'flagged',
    group: 'houses',
    decision: null,
  }

  it('keeps and excludes sales with a note, except where keeping does nothing', async () => {
    let decision: unknown = null
    const { inputs } = openSales(
      {},
      {
        'sales.list': () => ({
          sales: [
            { ...sale, decision },
            { ...sale, id: '0b6b7b1e-0000-4000-8000-00000000bbbb', status: 'partial', flags: [] },
          ],
          next: null,
        }),
        'sales.decide': (input: { decision: unknown; settingsVersion: number }) => {
          decision = input.decision
          const { settings } = exampleProject
          return {
            settings: { ...settings, groups },
            settingsVersion: input.settingsVersion + 1,
            acceptedSteps: [],
          }
        },
      },
    )
    const table = within(await screen.findByRole('region', { name: 'Sales' }))
    expect(await table.findByText('Its price only looks odd.')).toBeDefined()
    const button = (name: string, row = 0) =>
      table.getAllByRole<HTMLButtonElement>('button', { name })[row]!
    expect(button('Keep', 1).disabled).toBe(true)
    expect(button('Exclude', 1).disabled).toBe(false)
    fireEvent.click(button('Keep'))
    const note = (await table.findAllByLabelText('Note'))[0]!
    expect(button('Keep').getAttribute('aria-pressed')).toBe('true')
    await isSaved()
    fireEvent.change(note, { target: { value: ' Sold twice ' } })
    fireEvent.blur(note)
    await waitFor(() => expect(inputs('sales.decide')).toHaveLength(2))
    expect(inputs('sales.decide')).toMatchObject([
      { saleId: sale.id, settingsVersion: 1, decision: { choice: 'keep', note: null } },
      { saleId: sale.id, settingsVersion: 2, decision: { choice: 'keep', note: 'Sold twice' } },
    ])
  })

  it('lets anyone filter the sales, but only the owner decide', async () => {
    const api = withProject(
      { mine: false, settings: { ...exampleProject.settings, groups } },
      { 'sales.list': () => ({ sales: [sale], next: null }) },
    )
    open(`/projects/${PROJECT}/sales`)
    await screen.findByText('Its price only looks odd.')
    expect(screen.queryByRole('button', { name: 'Keep' })).toBeNull()
    const filter = screen.getByRole<HTMLSelectElement>('combobox', { name: /Outcome/ })
    fireEvent.change(filter, { target: { value: 'flagged' } })
    fireEvent.change(screen.getByRole('combobox', { name: /Group/ }), { target: { value: 'none' } })
    await waitFor(() =>
      expect(api.inputs('sales.list')).toContainEqual(
        expect.objectContaining({ status: 'flagged', group: null }),
      ),
    )
  })
})

it.each([
  [[1, 0.8], [0.8, 0.9, 1]],
  [[1], [1, 1.05]],
  [[0.52, 1.02], [0.5, 0.75, 1, 1.25]],
])('marks round levels around %s', (values, ticks) => {
  const found = ticksFor(values)
  expect(found.map((tick) => Number(tick.toFixed(2)))).toEqual(ticks)
})
