import { fireEvent, screen, waitFor, within } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { Refusal, withProject } from '../test/backend.ts'
import { open } from '../test/open.tsx'
import { DATASET, exampleProject, PROJECT } from '../test/project.ts'
import { withValuationDate } from './DataStep.tsx'

afterEach(() => vi.unstubAllGlobals())

const openData = async () => {
  open(`/projects/${PROJECT}/data`)
  await screen.findByRole('heading', { name: 'Data' })
}

describe('the Data step', () => {
  it("shows the dataset's counts, problems and gaps", async () => {
    withProject()
    await openData()
    expect(screen.getByText('1,995')).toBeDefined()
    const problems = screen.getAllByRole('listitem').map((item) => item.textContent)
    expect(problems.filter((text) => text.startsWith('Parcels'))).toEqual([
      expect.stringContaining('which get no value: 1'),
      expect.stringContaining('which are not on the map: 5'),
    ])
    const row = async (name: string) =>
      within((await screen.findByRole('rowheader', { name })).closest('tr')!)
        .getAllByRole('cell')
        .map((cell) => cell.textContent)
    expect(await row('Land use')).toEqual(['100%', '>99%'])
    expect(await row('Building type')).toEqual(['<1%', '–'])
  })

  it('saves changes by itself, then can be confirmed, and changing it takes that back', async () => {
    const { inputs } = withProject()
    await openData()
    const confirm = screen.getByRole<HTMLButtonElement>('button', { name: 'Confirm' })
    fireEvent.change(screen.getByLabelText('Units'), { target: { value: 'metric' } })
    fireEvent.change(screen.getByLabelText('Time zone'), { target: { value: 'UTC' } })
    expect(confirm.disabled).toBe(true)
    await waitFor(() => expect(screen.getByRole('status').textContent).toBe('Saved'))
    // Two changes, one save.
    expect(inputs('projects.save')).toMatchObject([
      { settingsVersion: 1, settings: { units: 'metric', time_zone: 'UTC' } },
    ])

    fireEvent.click(confirm)
    expect(await screen.findByRole('button', { name: 'Confirmed' })).toBeDefined()
    expect(screen.getByRole('img', { name: 'Confirmed' })).toBeDefined()
    expect(inputs('projects.confirm')).toMatchObject([{ settingsVersion: 2, step: 'data' }])

    fireEvent.change(screen.getByLabelText('Units'), { target: { value: 'imperial' } })
    expect(await screen.findByRole('button', { name: 'Confirm' })).toBeDefined()
    expect(screen.queryByRole('img', { name: 'Confirmed' })).toBeNull()
  })

  it('says why a save was refused, and keeps what was changed', async () => {
    withProject({}, { 'projects.save': () => { throw new Refusal(409, 'Reload the page.') } })
    await openData()
    const units = screen.getByLabelText<HTMLSelectElement>('Units')
    fireEvent.change(units, { target: { value: 'metric' } })
    expect((await screen.findByRole('alert')).textContent).toBe('Reload the page.')
    expect(units.value).toBe('metric')
    expect(screen.getByRole<HTMLButtonElement>('button', { name: 'Confirm' }).disabled).toBe(true)
  })

  it("can't be changed by anyone but the owner", async () => {
    withProject({ mine: false })
    await openData()
    expect(screen.getByText(/Alex's project/)).toBeDefined()
    expect(screen.getByRole<HTMLFieldSetElement>('group', { name: 'Data' }).disabled).toBe(true)
    expect(screen.queryByRole('button', { name: 'Confirm' })).toBeNull()
  })

  it('moves the sales window with the valuation date, unless someone chose it', () => {
    const { settings } = exampleProject
    const moved = withValuationDate(settings, '2025-07-01')
    expect(moved).toMatchObject({
      valuation_date: '2025-07-01',
      sales: { window_start: '2020-07-01' },
    })
    const chosen = { ...settings, sales: { ...settings.sales, window_start: '2022-01-01' } }
    expect(withValuationDate(chosen, '2025-07-01').sales.window_start).toBe('2022-01-01')
  })
})

describe('duplicating', () => {
  const COPY = '0b6b7b1e-0000-4000-8000-00000000c0c0'

  it("makes a copy of someone else's project, and opens it", async () => {
    const { inputs } = withProject({ mine: false }, { 'projects.duplicate': () => ({ id: COPY }) })
    const { router } = open(`/projects/${PROJECT}/sales`)
    const name = await screen.findByLabelText<HTMLInputElement>('Name')
    expect(name.value).toBe('Copy of Example county')
    fireEvent.change(name, { target: { value: 'Mine' } })
    fireEvent.click(screen.getByRole('button', { name: 'Make a copy' }))
    await waitFor(() => expect(router.state.location.pathname).toBe(`/projects/${COPY}/data`))
    expect(inputs('projects.duplicate')).toEqual([{ from: PROJECT, name: 'Mine' }])
  })

  it('says why it failed, and stays', async () => {
    withProject({}, {
      'projects.duplicate': () => {
        throw new Refusal(404, "This project doesn't exist.")
      },
    })
    await openData()
    fireEvent.click(screen.getByRole('button', { name: 'Make a copy' }))
    expect((await screen.findByRole('alert')).textContent).toContain("doesn't exist")
  })
})

describe('a new project', () => {
  it('imports the chosen dataset, waits for it, and starts from it', async () => {
    const statuses = ['downloading', 'ready'] as const
    let asked = 0
    const status = () => statuses[Math.min(asked, 1)]
    const { inputs } = withProject({}, {
      'datasets.list': () => ({
        datasets: [
          {
            civilOsDatasetId: 'c',
            legalAsOf: '2026-01-01T05:00:00.000Z',
            salesSince: null,
            createdAt: null,
            hasValuation: true,
            here: asked === 0 ? null : { id: DATASET, status: status(), error: null },
          },
        ],
        next: null,
      }),
      'datasets.valuations': () => [],
      'datasets.import': () => ({ id: DATASET }),
      'datasets.get': () => {
        const answer = { id: DATASET, status: status(), error: null }
        asked += 1
        return answer
      },
      'projects.create': () => ({ id: PROJECT }),
    })
    const { router } = open('/projects/new')
    fireEvent.click(await screen.findByRole('button', { name: 'Choose' }))
    expect(await screen.findByText(/Downloading the dataset/)).toBeDefined()
    const name = await screen.findByLabelText('Name', {}, { timeout: 4000 })
    expect(await screen.findByRole('cell', { name: 'Ready' })).toBeDefined()
    fireEvent.change(name, { target: { value: 'Mine' } })
    fireEvent.click(screen.getByRole('button', { name: 'Create project' }))
    await waitFor(() => expect(router.state.location.pathname).toBe(`/projects/${PROJECT}/data`))
    expect(inputs('datasets.import')).toEqual([{ civilOsDatasetId: 'c' }])
    expect(inputs('projects.create')).toMatchObject([{ name: 'Mine', datasetId: DATASET }])
  })
})
