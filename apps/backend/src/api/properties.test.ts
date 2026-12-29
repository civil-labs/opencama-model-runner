import { randomUUID } from 'node:crypto'
import { readFile } from 'node:fs/promises'
import { basename, dirname, join } from 'node:path'
import { afterAll, beforeAll, expect, inject, it } from 'vitest'
import type { CivilOs } from '../civil-os/client.ts'
import { datasetSummary } from '../datasets/summary.ts'
import { tables } from '../db/index.ts'
import { testApp } from '../test/app.ts'
import { testDatabase, type TestDatabase } from '../test/database.ts'
import { addUser } from '../test/rows.ts'
import { appRouter } from './router.ts'

const county = inject('county')
let database: TestDatabase
let api: ReturnType<typeof appRouter.createCaller>
let datasetId: string
let projectId: string

beforeAll(async () => {
  database = await testDatabase()
  const { db } = database
  const written = await readFile(join(county, 'prepared', 'dataset.json'), 'utf8')
  const summary = datasetSummary.parse(JSON.parse(written))
  datasetId = randomUUID()
  await db.insert(tables.datasets).values({
    id: datasetId,
    civilOsDatasetId: randomUUID(),
    legalAsOf: new Date(summary.legal_as_of),
    salesSince: '2020-01-01',
    status: 'ready',
    folder: basename(county),
    summary,
  })
  api = appRouter.createCaller({
    ...testApp(database, { VOLUME_PATH: dirname(county) }).services,
    civilOs: {} as CivilOs,
    session: { idHash: 'h', user: { id: await addUser(db), name: null, email: null } },
  })
  const timeZone = 'America/New_York'
  projectId = (await api.projects.create({ name: 'P', datasetId, timeZone })).id
})
afterAll(() => database.close())

it('suggests groups that can be saved, and previews them once they are', async () => {
  const groups = await api.properties.suggestions({ projectId })
  expect(groups.map(({ id }) => id)).toEqual([
    'condos_townhomes',
    'commercial_industrial',
    'single_family',
  ])
  const { settings } = await api.projects.get({ id: projectId })
  await api.projects.save({ projectId, settingsVersion: 1, settings: { ...settings, groups } })
  const preview = await api.properties.preview({ projectId, settingsVersion: 2 })
  expect(preview.groups.map(({ id, name, color }) => ({ id, name, color }))).toEqual(
    groups.map(({ id, name, color }) => ({ id, name, color })),
  )
  // Only those with enough sales start out modeled.
  for (const [i, { improvedSales }] of preview.groups.entries()) {
    expect(groups[i]!.modeled, `${improvedSales} sales`).toBe(improvedSales >= 15)
  }
  expect(preview.unassigned.parcels).toBe(0)
  const { parcelIds } = await api.properties.map({ datasetId })
  expect(parcelIds).toHaveLength(preview.places.length)
})

it("offers each group what its parcels have, and starts with the usual ones", async () => {
  const { settingsVersion, settings } = await api.projects.get({ id: projectId })
  const found = await api.properties.variables({ projectId, settingsVersion })
  expect(found.map(({ id }) => id)).toEqual(
    settings.groups.filter((g) => g.modeled).map(({ id }) => id),
  )
  const group = (id: string) => found.find((g) => g.id === id)!
  const variable = (id: string, name: string) =>
    group(id).variables.find((v) => v.name === name)!
  expect(group('single_family').usual.linear).toEqual([
    'bldg_area_sq_m',
    'land_area_sq_m',
    'bldg_effective_age_years',
    'bldg_quality_num',
    'bldg_condition_num',
    'bldg_rooms_bed',
    'bldg_rooms_bath_full',
    'bldg_rooms_bath_half',
    'neighborhood',
  ])
  // A few parcels have no shape, so nobody knows where they are.
  expect(group('single_family').usual.ml).toEqual([
    ...group('single_family').usual.linear,
    'latitude',
    'longitude',
  ])
  expect(variable('single_family', 'latitude').fitsLinear).toBe(false)
  // Condos share a shape, so their land has no size.
  expect(variable('condos_townhomes', 'land_area_sq_m')).toMatchObject({ has: 0, fitsLinear: false })
  expect(group('condos_townhomes').usual.ml).not.toContain('land_area_sq_m')
})

it('describes a parcel, without what is blank', async () => {
  const { parcelIds, bounds } = await api.properties.map({ datasetId })
  const [west, south, east, north] = bounds!
  const all = parcelIds.slice(0, 40).map((parcelId) => api.properties.parcel({ datasetId, parcelId }))
  const parcels = await Promise.all(all)
  const value = (parcel: (typeof parcels)[number], name: string) =>
    parcel.values.find(({ field }) => field === name)?.value
  const vacant = parcels.find((parcel) => value(parcel, 'is_vacant') === true)!
  expect(value(vacant, 'land_use')).toBeDefined()
  expect(value(vacant, 'bldg_type')).toBeUndefined()
  const [x1, y1, x2, y2] = vacant.box!
  expect(x1 >= west && y1 >= south && x2 <= east && y2 <= north && x1 < x2 && y1 < y2).toBe(true)
  await expect(api.properties.parcel({ datasetId, parcelId: "' or true --" })).rejects.toThrow(
    "This parcel doesn't exist.",
  )
})

it("says when a dataset doesn't have a field", async () => {
  await expect(api.properties.values({ datasetId, field: 'price' })).rejects.toThrow(
    'This dataset has no field called "price".',
  )
})
