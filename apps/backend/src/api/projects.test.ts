import { randomUUID } from 'node:crypto'
import type { ModelGroup, ProjectSettings, Step } from '@model-runner/contracts'
import type { TRPCError } from '@trpc/server'
import { eq } from 'drizzle-orm'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import type { CivilOs } from '../civil-os/client.ts'
import { tables } from '../db/index.ts'
import { testApp } from '../test/app.ts'
import { testDatabase, type TestDatabase } from '../test/database.ts'
import { addDataset, addProject, addUser, exampleSettings, exampleSummary } from '../test/rows.ts'
import { appRouter } from './router.ts'

let database: TestDatabase
let owner: string
beforeAll(async () => {
  database = await testDatabase()
  owner = await addUser(database.db)
})
afterAll(() => database.close())

const as = (id = owner) =>
  appRouter.createCaller({
    ...testApp(database).services,
    civilOs: {} as CivilOs,
    session: { idHash: 'h', user: { id, name: null, email: null } },
  }).projects
const refusal = async (promise: Promise<unknown>) => {
  const error = await promise.then(
    () => expect.fail('it was allowed'),
    (caught: unknown) => caught as TRPCError,
  )
  return [error.code, error.message]
}

describe('creating a project', () => {
  it('starts from the dataset, with dates in the time zone it was given', async () => {
    const datasetId = await addDataset(database.db)
    const input = { name: ' County ', datasetId, timeZone: 'America/New_York' }
    const { id } = await as().create(input)
    const project = await as().get({ id })
    expect(project).toMatchObject({
      name: 'County',
      mine: true,
      settingsVersion: 1,
      acceptedSteps: [],
      dataset: { id: datasetId, summary: exampleSummary },
    })
    // The dataset's legal date is midnight there.
    expect(project.settings).toMatchObject({
      time_zone: 'America/New_York',
      valuation_date: '2026-01-01',
      neighborhoods: { definition_id: exampleSummary.neighborhood_definitions[0]!.id },
      groups: [],
      sales: { window_start: '2021-01-01' },
    })
    const west = await as().create({ ...input, timeZone: 'America/Los_Angeles' })
    const { settings } = await as().get({ id: west.id })
    expect(settings.valuation_date).toBe('2025-12-31')
    expect((await as().list()).map((p) => p.id)).toEqual(expect.arrayContaining([id, west.id]))
  })

  it('needs a dataset that has been imported', async () => {
    const datasetId = await addDataset(database.db, 'downloading')
    const made = as().create({ name: 'P', datasetId, timeZone: 'UTC' })
    expect((await refusal(made))[1]).toContain('ready')
  })

  it("can be seen, but not changed, by others", async () => {
    const projectId = await addProject(database.db, owner)
    const other = as(await addUser(database.db))
    expect(await other.get({ id: projectId })).toMatchObject({ mine: false })
    expect((await other.list()).find((p) => p.id === projectId)).toMatchObject({ mine: false })
    const save = other.save({ projectId, settingsVersion: 1, settings: exampleSettings })
    expect((await refusal(save))[0]).toBe('FORBIDDEN')
    const confirm = other.confirm({ projectId, settingsVersion: 1, step: 'data' })
    expect((await refusal(confirm))[0]).toBe('FORBIDDEN')
    expect((await refusal(other.get({ id: randomUUID() })))[0]).toBe('NOT_FOUND')
  })
})

describe('duplicating', () => {
  it("gives anyone a project of their own, and leaves the original alone", async () => {
    const { db } = database
    const projectId = await addProject(db, owner, { accepted: ['data', 'groups', 'sales', 'variables'] })
    const saleId = randomUUID()
    const decision = { projectId, saleId, choice: 'keep' as const, note: 'I know this one' }
    await db.insert(tables.saleDecisions).values(decision)
    const everything = async () => [
      await db.select().from(tables.projects).where(eq(tables.projects.id, projectId)),
      await db.select().from(tables.saleDecisions).where(eq(tables.saleDecisions.projectId, projectId)),
    ]
    const before = await everything()

    const colleague = as(await addUser(db))
    const { id } = await colleague.duplicate({ from: projectId, name: ' Mine ' })
    const { settings, dataset } = await as().get({ id: projectId })
    const copy = await colleague.get({ id })
    expect(copy).toMatchObject({ name: 'Mine', mine: true, settings, dataset, acceptedSteps: [] })
    const copied = tables.saleDecisions
    expect(await db.select().from(copied).where(eq(copied.projectId, id))).toMatchObject([
      { ...decision, projectId: id },
    ])

    // From here on they're separate.
    const changed = { ...settings, units: 'metric' as const }
    await colleague.save({ projectId: id, settingsVersion: 1, settings: changed })
    await db.delete(copied).where(eq(copied.projectId, id))
    expect(await everything()).toEqual(before)
    const refused = colleague.save({ projectId, settingsVersion: 1, settings: changed })
    expect((await refusal(refused))[0]).toBe('FORBIDDEN')
  })

  it('needs a project and a name', async () => {
    const missing = as().duplicate({ from: randomUUID(), name: 'Mine' })
    expect((await refusal(missing))[0]).toBe('NOT_FOUND')
    const from = await addProject(database.db, owner)
    expect((await refusal(as().duplicate({ from, name: ' ' })))[0]).toBe('BAD_REQUEST')
  })
})

describe('saving', () => {
  it('refuses a save that started from an older version, and keeps the newer one', async () => {
    const projectId = await addProject(database.db, owner)
    const settings: ProjectSettings = { ...exampleSettings, units: 'metric' }
    const saved = await as().save({ projectId, settingsVersion: 1, settings })
    expect(saved).toMatchObject({ settingsVersion: 2, settings: { units: 'metric' } })
    const late = { projectId, settingsVersion: 1 }
    const save = as().save({ ...late, settings: exampleSettings })
    expect((await refusal(save))[0]).toBe('CONFLICT')
    expect((await refusal(as().confirm({ ...late, step: 'data' })))[0]).toBe('CONFLICT')
    expect((await as().get({ id: projectId })).settings.units).toBe('metric')
  })

  const accepted: Step[] = ['data', 'groups', 'sales', 'evaluate', 'variables', 'models']
  const group = (changes: Partial<ModelGroup>): Partial<ProjectSettings> => ({
    groups: [{ ...exampleSettings.groups[0]!, ...changes }],
  })
  it.each<[string, Partial<ProjectSettings>, Step | null]>([
    ['nothing', {}, null],
    ['the units', { units: 'metric' }, 'data'],
    ['the time zone', { time_zone: 'UTC' }, 'data'],
    ['the valuation date', { valuation_date: '2025-06-01' }, 'data'],
    ['a rule', group({ conditions: [{ field: 'is_vacant', op: 'is_blank' }] }), 'groups'],
    ['whether a group is modeled', group({ modeled: false }), 'groups'],
    ['the sales window', { sales: { ...exampleSettings.sales, window_start: '2020-01-01' } }, 'sales'],
    ['time adjustment', group({ time_adjustment: false }), 'sales'],
    ['a category', group({ category: 'commercial' }), 'evaluate'],
    ['the variables', group({ ml_variables: ['land_use'] }), 'variables'],
    ['the models', group({ engines: ['mra'] }), 'models'],
    ['the tuning', { tuning_trials: 10 }, 'models'],
    ['the first of two', { ...group({ engines: ['mra'] }), units: 'metric' }, 'data'],
  ])('clears the right steps after changing %s', async (_, changes, first) => {
    const projectId = await addProject(database.db, owner, { accepted })
    const settings = { ...exampleSettings, ...changes }
    const { acceptedSteps } = await as().save({ projectId, settingsVersion: 1, settings })
    expect(acceptedSteps).toEqual(first ? accepted.slice(0, accepted.indexOf(first)) : accepted)
  })

  it.each<[string, Partial<ProjectSettings>]>([
    ['a field it lacks', group({ conditions: [{ field: 'nothing', op: 'is_blank' }] })],
    ['a number rule on text', group({ conditions: [{ field: 'land_use', op: 'at_least', value: 1 }] })],
    ['text for a yes or no', group({ conditions: [{ field: 'is_vacant', op: 'is_one_of', values: ['x'] }] })],
    ['neighborhoods it lacks', { neighborhoods: { source: 'legal', definition_id: 'x' } }],
  ])("refuses settings that don't fit the dataset: %s", async (_, changes) => {
    const projectId = await addProject(database.db, owner)
    const settings = { ...exampleSettings, ...changes }
    const save = as().save({ projectId, settingsVersion: 1, settings })
    expect((await refusal(save))[0]).toBe('BAD_REQUEST')
  })
})

describe('confirming', () => {
  it('goes in order, and needs a group to model', async () => {
    const projectId = await addProject(database.db, owner, { groups: [] })
    const confirm = (settingsVersion: number, step: 'data' | 'groups') =>
      as().confirm({ projectId, settingsVersion, step })
    expect((await refusal(confirm(1, 'groups')))[1]).toContain('Data step first')
    expect((await confirm(1, 'data')).acceptedSteps).toEqual(['data'])
    expect((await refusal(confirm(2, 'groups')))[1]).toContain('at least one group')
    const saved = await as().save({ projectId, settingsVersion: 2, settings: exampleSettings })
    expect(saved.acceptedSteps).toEqual(['data'])
    expect((await confirm(3, 'groups')).acceptedSteps).toEqual(['data', 'groups'])
  })
})
