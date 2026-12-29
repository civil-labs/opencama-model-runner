import type { ProjectSettings } from '@model-runner/contracts'
import { fireEvent, screen, waitFor, within } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { Project } from '../projects/editor.ts'
import { backend, Refusal } from '../test/backend.ts'
import { open } from '../test/open.tsx'
import { DATASET, exampleProject, PROJECT } from '../test/project.ts'
import { withValuationDate } from './DataStep.tsx'

afterEach(() => vi.unstubAllGlobals())

const about = () => ({ version: 'dev', basemapStyleUrl: 'https://tiles.example.com/s.json' })
type Save = { settingsVersion: number; settings: ProjectSettings }

/** An API with one project, which it keeps. */
function withProject(changes: Partial<Project> = {}, others = {}) {
  let project = { ...exampleProject, ...changes }
  const saved = () => {
    const { settings, settingsVersion, acceptedSteps } = project
    return { settings, settingsVersion, acceptedSteps }
  }
  return backend({
    about,
    'projects.list': () => [],
    'projects.get': () => project,
    'projects.save': ({ settingsVersion, settings }: Save) => {
      if (settingsVersion !== project.settingsVersion) throw new Refusal(409, 'Reload the page.')
      project = { ...project, settings, settingsVersion: settingsVersion + 1, acceptedSteps: [] }
      return saved()
    },
    'projects.confirm': ({ step }: { step: 'data' }) => {
      const { settingsVersion } = project
      project = { ...project, acceptedSteps: [step], settingsVersion: settingsVersion + 1 }
      return saved()
    },
    'properties.completeness': () => [
      { name: 'land_use', parcels: { has: 1995, of: 1995 }, sales: { has: 999, of: 1000 } },
      { name: 'bldg_type', parcels: { has: 1, of: 1500 }, sales: { has: 0, of: 0 } },
    ],
    ...others,
  })
}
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

describe('a new project', () => {
  it('imports the chosen dataset, waits for it, and starts from it', async () => {
    const statuses = ['downloading', 'ready']
    const { inputs } = withProject({}, {
      'datasets.list': () => ({
        datasets: [
          {
            civilOsDatasetId: 'c',
            legalAsOf: '2026-01-01T05:00:00.000Z',
            salesSince: null,
            createdAt: null,
            hasValuation: true,
            here: null,
          },
        ],
        next: null,
      }),
      'datasets.valuations': () => [],
      'datasets.import': () => ({ id: DATASET }),
      'datasets.get': () => ({ id: DATASET, status: statuses.shift() ?? 'ready', error: null }),
      'projects.create': () => ({ id: PROJECT }),
    })
    const { router } = open('/projects/new')
    fireEvent.click(await screen.findByRole('button', { name: 'Choose' }))
    expect(await screen.findByText(/Downloading the dataset/)).toBeDefined()
    const name = await screen.findByLabelText('Name', {}, { timeout: 4000 })
    fireEvent.change(name, { target: { value: 'Mine' } })
    fireEvent.click(screen.getByRole('button', { name: 'Create project' }))
    await waitFor(() => expect(router.state.location.pathname).toBe(`/projects/${PROJECT}/data`))
    expect(inputs('datasets.import')).toEqual([{ civilOsDatasetId: 'c' }])
    expect(inputs('projects.create')).toMatchObject([{ name: 'Mine', datasetId: DATASET }])
  })
})
