/** With a real run on a synthetic county, which takes a while. It needs uv. */
import { randomUUID } from 'node:crypto'
import { mkdir, readFile, writeFile } from 'node:fs/promises'
import { basename, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import type { Condition, ModelGroup, ProjectSettings } from '@model-runner/contracts'
import { eq } from 'drizzle-orm'
import { afterAll, beforeAll, describe, expect, inject, it } from 'vitest'
import { tables } from '../db/index.ts'
import { DuckDB } from '../properties/duckdb.ts'
import type { RatioStudy } from '../sales/check.ts'
import { testApp } from '../test/app.ts'
import { APP_URL, Browser } from '../test/browser.ts'
import {
  addCounty,
  countyApi,
  finishCheck,
  newCountyProject,
  prepared,
  refusal,
  volume,
  type Api,
} from '../test/county-project.ts'
import { python } from '../test/county.ts'
import { testDatabase, type TestDatabase } from '../test/database.ts'
import { addUser, setState } from '../test/rows.ts'
import { DEMO_CLIENT, DEMO_SCOPE, testStandIn } from '../test/stand-in.ts'

const script = fileURLToPath(new URL('../../../worker/tests/ran.py', import.meta.url))
const folder = `${basename(inject('county'))}/run`
const VALUED = 'single_family'
const TOO_FEW = 'new_shops'

interface RunFile {
  figures: Record<string, Record<string, RatioStudy> | null>
  final_model: Record<string, string>
  valued_parcels: number
  versions: Record<string, string>
}

let database: TestDatabase
let api: Api
let projectId: string
let runId: string
let datasetId: string
let ran: RunFile

const rowsOf = <Row>(name: string) =>
  new DuckDB({ volume }).query<Row>(`from '${join(volume, folder, name)}.parquet'`)

/** Regression alone, which is quick, on houses and on a few shops. */
function onlyLinear(settings: ProjectSettings): ProjectSettings {
  const houses: ModelGroup = {
    ...settings.groups.find(({ id }) => id === VALUED)!,
    engines: ['mra', 'multi_mra'],
    linear_variables: ['bldg_area_sq_m', 'bldg_quality_num', 'neighborhood'],
    ml_variables: ['bldg_area_sq_m'],
  }
  const conditions: Condition[] = [
    { field: 'land_use', op: 'is_one_of', values: ['Retail'] },
    { field: 'bldg_year_built', op: 'at_least', value: 2000 },
  ]
  const newShops = { ...houses, id: TOO_FEW, name: 'New shops', conditions, match: 'all' as const }
  return { ...settings, groups: [newShops, houses] }
}

beforeAll(async () => {
  database = await testDatabase()
  const { db } = database
  api = countyApi(database)(await addUser(db))
  datasetId = await addCounty(db)
  const project = await newCountyProject(api, datasetId, onlyLinear)
  projectId = project.projectId
  await finishCheck(db, api, projectId)
  let { settingsVersion } = project
  for (const step of ['data', 'groups', 'sales'] as const) {
    settingsVersion = (await api.projects.confirm({ projectId, settingsVersion, step })).settingsVersion
  }
  await db
    .update(tables.projects)
    .set({ acceptedSteps: ['data', 'groups', 'sales', 'variables'] })
    .where(eq(tables.projects.id, projectId))

  const { settings } = await api.projects.get({ id: projectId })
  await mkdir(join(volume, folder))
  const input = join(volume, folder, 'input.json')
  await writeFile(input, JSON.stringify(settings))
  await python(script, prepared, input, join(volume, folder))
  ran = JSON.parse(await readFile(join(volume, folder, 'run.json'), 'utf8')) as RunFile

  await api.runs.start({ projectId, settingsVersion, name: 'Real' })
  runId = (await api.runs.list({ projectId, settingsVersion }))[0]!.id
  // As the worker saves them.
  await db
    .update(tables.runs)
    .set({ folder, result: { ...ran }, toolVersions: ran.versions })
    .where(eq(tables.runs.id, runId))
  for (const [modelGroup, models] of Object.entries(ran.figures)) {
    for (const [model, { sales, median, cod }] of Object.entries(models ?? {})) {
      const figures = { median: median?.value, medianLow: median?.low, cod: cod?.value }
      const row = { runId, modelGroup, model, salesSet: 'holdout' as const, sales, ...figures }
      await db.insert(tables.runMetrics).values(row)
    }
  }
  const [job] = await db.select().from(tables.jobs).where(eq(tables.jobs.runId, runId))
  await setState(db, job!.id, 'succeeded')
}, 180_000)
afterAll(() => database.close())

const input = () => ({ projectId, runId })

describe("a finished run's results", () => {
  it('has the figures of each model and the existing values, on the same sales', async () => {
    const run = await api.runs.get(input())
    expect(run).toMatchObject({ name: 'Real', salesKept: 0, valuedParcels: ran.valued_parcels })
    const group = run.groups.find(({ id }) => id === VALUED)!
    expect(group.finalModel).toBe('ensemble')
    expect(group.studies.map(({ model }) => model).sort()).toEqual(
      ['ensemble', 'existing', 'mra', 'multi_mra'],
    )
    expect(new Set(group.studies.map(({ study }) => study.sales)).size).toBe(1)
    const { study } = group.studies.find(({ model }) => model === 'mra')!
    expect(study.median!.value).toBe(ran.figures[VALUED]!.mra!.median!.value)
    const none = run.groups.find(({ id }) => id === TOO_FEW)
    expect(none).toMatchObject({ finalModel: null, studies: [] })
    expect(run.groups).toHaveLength(2)
  })

  it("lists every parcel's value in the map's order, in total or for its size", async () => {
    const { parcelIds } = await api.properties.map({ datasetId })
    const written = await rowsOf<{ parcel_id: string; market_value: number }>('predictions')
    const expected = new Map(written.map((row) => [row.parcel_id, row.market_value]))
    const { values, places } = await api.runs.values({ ...input(), measure: 'total' })
    expect(values).toHaveLength(parcelIds.length)
    expect(values.filter((value) => value !== null)).toHaveLength(ran.valued_parcels)
    values.forEach((value, i) => {
      const wanted = expected.get(parcelIds[i]!)
      if (wanted === undefined) expect([value, places[i]]).toEqual([null, -1])
      else expect(value).toBeCloseTo(wanted, 1)
    })

    const { values: each } = await api.runs.values({ ...input(), measure: 'building' })
    const i = values.findIndex((value) => value !== null)
    const { values: known } = (await api.properties.parcel({ datasetId, parcelId: parcelIds[i]! }))
    const size = known.find(({ field }) => field === 'bldg_area_sq_m')!.value as number
    expect(each[i]).toBeCloseTo(values[i]! / size, 1)
  })

  it('describes a parcel: every model, the existing value and its sales', async () => {
    const [sale] = await rowsOf<{ parcel_id: string; price_time_adjusted: number }>('sales')
    const found = await api.runs.parcel({ ...input(), parcelId: sale!.parcel_id })
    expect(found.models.map(({ model }) => model).sort()).toEqual(['ensemble', 'mra', 'multi_mra'])
    expect(found.existing).toBeGreaterThan(0)
    expect(found.sales.map(({ adjustedPrice }) => adjustedPrice)).toContainEqual(
      expect.closeTo(sale!.price_time_adjusted, 2),
    )
    expect(await api.runs.parcel({ ...input(), parcelId: 'none' })).toEqual({
      group: null,
      models: [],
      existing: null,
      sales: [],
    })
  })

  it("isn't found under another project, or before it has finished", async () => {
    const other = await newCountyProject(api, datasetId)
    const wrong = api.runs.get({ projectId: other.projectId, runId })
    expect((await refusal(wrong))[0]).toBe('NOT_FOUND')
    expect((await refusal(api.runs.get({ projectId, runId: randomUUID() })))[0]).toBe('NOT_FOUND')
  })
})

describe('downloads', () => {
  it('have every value, for people who are signed in', async () => {
    const standIn = await testStandIn()
    const { app } = testApp(database, {
      APP_URL,
      VOLUME_PATH: volume,
      CIVIL_OS_URL: standIn.url,
      OIDC_CLIENT_ID: DEMO_CLIENT.id,
      OIDC_CLIENT_SECRET: DEMO_CLIENT.secret,
      OIDC_SCOPE: DEMO_SCOPE,
    })
    const browser = new Browser(app)
    const path = `/api/runs/${runId}/values`
    expect((await browser.request(`${path}.csv`)).status).toBe(401)
    await browser.signIn()

    const csv = await browser.request(`${path}.csv`)
    expect(csv.headers.get('content-disposition')).toBe(
      `attachment; filename="values-${runId.slice(0, 8)}.csv"`,
    )
    const [header, first, ...rest] = (await csv.text()).trimEnd().split('\r\n')
    expect(header).toBe('parcel_id,legacy_id,model_group,market_value')
    expect(rest).toHaveLength(ran.valued_parcels - 1)
    expect(first).toMatch(/^[0-9a-f-]{36},P\d+,[a-z_]+,\d+(\.\d+)?$/)

    const parquet = await browser.request(`${path}.parquet`)
    const written = await readFile(join(volume, folder, 'predictions.parquet'))
    expect(Buffer.from(await parquet.arrayBuffer()).equals(written)).toBe(true)

    for (const none of [`${randomUUID()}/values.csv`, 'x/values.csv', `${runId}/run.json`]) {
      expect((await browser.request(`/api/runs/${none}`)).status, none).toBe(404)
    }
    await standIn.close()
  })
})
