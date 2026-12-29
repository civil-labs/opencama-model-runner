import { randomUUID } from 'node:crypto'
import type { ModelGroup, ProjectSettings, Step } from '@model-runner/contracts'
import { desc, eq } from 'drizzle-orm'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { tables } from '../db/index.ts'
import {
  addCounty,
  countyApi,
  finishCheck,
  newCountyProject,
  refusal,
  type Api,
} from '../test/county-project.ts'
import { testDatabase, type TestDatabase } from '../test/database.ts'
import { addUser, setState } from '../test/rows.ts'

let database: TestDatabase
let owner: string
let datasetId: string
let as: (id: string) => Api
const api = () => as(owner)

const lists = { linear_variables: ['bldg_area_sq_m'], ml_variables: ['bldg_area_sq_m', 'latitude'] }
const eachGroup = (change: Partial<ModelGroup>) => (settings: ProjectSettings) => ({
  ...settings,
  groups: settings.groups.map((group) => ({ ...group, ...change })),
})

beforeAll(async () => {
  database = await testDatabase()
  as = countyApi(database)
  owner = await addUser(database.db)
  datasetId = await addCounty(database.db)
})
afterAll(() => database.close())

/** Confirmed up to the Variables step. */
async function readyProject() {
  const { projectId } = await newCountyProject(api(), datasetId, eachGroup(lists))
  await finishCheck(database.db, api(), projectId)
  for (const step of ['data', 'groups', 'sales', 'variables'] as const) await confirm(projectId, step)
  return projectId
}
const version = async (projectId: string) =>
  (await api().projects.get({ id: projectId })).settingsVersion
const confirm = async (projectId: string, step: Step) =>
  api().projects.confirm({ projectId, settingsVersion: await version(projectId), step })
const start = async (projectId: string, name: string | null = null) =>
  api().runs.start({ projectId, settingsVersion: await version(projectId), name })
const list = async (projectId: string) =>
  api().runs.list({ projectId, settingsVersion: await version(projectId) })
async function edit(projectId: string, change: (settings: ProjectSettings) => ProjectSettings) {
  const { settings, settingsVersion } = await api().projects.get({ id: projectId })
  await api().projects.save({ projectId, settingsVersion, settings: change(settings) })
}
async function finishRun(projectId: string) {
  const { jobs } = tables
  const mine = await database.db
    .select()
    .from(jobs)
    .where(eq(jobs.projectId, projectId))
    .orderBy(desc(jobs.createdAt))
  await setState(database.db, mine[0]!.id, 'succeeded')
}

describe('starting a run', () => {
  it('needs the steps before it, with a sales check that is up to date', async () => {
    const { projectId } = await newCountyProject(api(), datasetId, eachGroup(lists))
    expect((await refusal(start(projectId)))[1]).toContain('Confirm the Data')
    expect((await refusal(confirm(projectId, 'variables')))[1]).toContain('Confirm the Data')
    const ready = await readyProject()
    await start(ready)
    expect(await list(ready)).toMatchObject([{ name: null, state: 'queued', active: true }])
    expect((await refusal(start(ready)))[0]).toBe('CONFLICT')
  })

  it('needs variables for the models that are chosen now', async () => {
    const projectId = await readyProject()
    await edit(projectId, eachGroup({ engines: [] }))
    expect((await refusal(start(projectId)))[1]).toContain('at least one model')
    // Latitude isn't known for every parcel.
    await edit(projectId, eachGroup({ engines: ['mra'], linear_variables: ['latitude'] }))
    const [code, message] = await refusal(confirm(projectId, 'variables'))
    expect(code).toBe('PRECONDITION_FAILED')
    expect(message).toMatch(/Linear models can't use .+, because it has blanks/)
  })

  it('is for the owner, on the settings they see', async () => {
    const projectId = await readyProject()
    const other = as(await addUser(database.db))
    const input = { projectId, settingsVersion: await version(projectId), name: null }
    expect((await refusal(other.runs.start(input)))[0]).toBe('FORBIDDEN')
    const late = api().runs.start({ ...input, settingsVersion: 1 })
    expect((await refusal(late))[0]).toBe('CONFLICT')
    await start(projectId, ' First ')
    const [run] = await other.runs.list(input)
    expect(run).toMatchObject({ name: 'First', isCurrent: true })
    const cancel = other.runs.cancel({ projectId, runId: run!.id })
    expect((await refusal(cancel))[0]).toBe('FORBIDDEN')
  })
})

it("keeps a finished run as it was when the project changes, and says it's not current", async () => {
  const projectId = await readyProject()
  expect((await refusal(confirm(projectId, 'models')))[1]).toContain('Run the models first')
  await start(projectId, 'First')
  await finishRun(projectId)
  const saved = () => database.db.select().from(tables.runs).where(eq(tables.runs.projectId, projectId))
  const before = await saved()
  expect((await confirm(projectId, 'models')).acceptedSteps).toContain('models')
  expect((await confirm(projectId, 'results')).acceptedSteps).toContain('results')

  // How figures are judged isn't part of a run.
  await edit(projectId, eachGroup({ category: 'commercial' }))
  expect(await list(projectId)).toMatchObject([{ state: 'succeeded', isCurrent: true }])
  await edit(projectId, eachGroup({ engines: ['mra'] }))
  expect(await list(projectId)).toMatchObject([{ name: 'First', isCurrent: false }])
  expect(await saved()).toEqual(before)
  await confirm(projectId, 'variables')
  expect((await refusal(confirm(projectId, 'models')))[1]).toContain('Run the models first')
  await start(projectId, 'Second')
  expect((await list(projectId)).map(({ name }) => name)).toEqual(['Second', 'First'])
})

it('cancels a run of this project', async () => {
  const projectId = await readyProject()
  await start(projectId)
  const [run] = await list(projectId)
  const none = api().runs.cancel({ projectId, runId: randomUUID() })
  expect((await refusal(none))[0]).toBe('NOT_FOUND')
  const { projectId: another } = await newCountyProject(api(), datasetId)
  const wrong = api().runs.cancel({ projectId: another, runId: run!.id })
  expect((await refusal(wrong))[0]).toBe('NOT_FOUND')
  await api().runs.cancel({ projectId, runId: run!.id })
  expect(await list(projectId)).toMatchObject([{ state: 'cancelled', active: false }])
})
