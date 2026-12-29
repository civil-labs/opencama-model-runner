/** With a real check of a synthetic county's sales, which takes a while. It needs uv. */
import { randomUUID } from 'node:crypto'
import { mkdir, readFile, writeFile } from 'node:fs/promises'
import { basename, dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import type { ProjectSettings } from '@model-runner/contracts'
import { TRPCError } from '@trpc/server'
import { eq } from 'drizzle-orm'
import { afterAll, beforeAll, describe, expect, inject, it } from 'vitest'
import type { CivilOs } from '../civil-os/client.ts'
import { datasetSummary } from '../datasets/summary.ts'
import { tables } from '../db/index.ts'
import { DuckDB } from '../properties/duckdb.ts'
import { testApp } from '../test/app.ts'
import { python } from '../test/county.ts'
import { testDatabase, type TestDatabase } from '../test/database.ts'
import { addUser, setState } from '../test/rows.ts'
import { appRouter } from './router.ts'

const county = inject('county')
const script = fileURLToPath(new URL('../../../worker/tests/checked.py', import.meta.url))
const checkFolder = `${basename(county)}/check`

let database: TestDatabase
let owner: string
let datasetId: string
/** With a finished check that's up to date. */
let checked: string
/** What the worker made of each sale. */
let worked: Map<string, { status: string; group: string | null }>

// One for all calls, since each has a DuckDB to start.
let services: ReturnType<typeof testApp>['services']
const as = (id: string) =>
  appRouter.createCaller({
    ...services,
    civilOs: {} as CivilOs,
    session: { idHash: 'h', user: { id, name: null, email: null } },
  })
const api = () => as(owner)

async function newProject(): Promise<{ projectId: string; settingsVersion: number }> {
  const timeZone = 'America/New_York'
  const { id: projectId } = await api().projects.create({ name: 'P', datasetId, timeZone })
  const groups = await api().properties.suggestions({ projectId })
  const { settings, dataset } = await api().projects.get({ id: projectId })
  const code = (name: string) => dataset.summary.transfer_codes.find((c) => c.name === name)!.id
  const changed: ProjectSettings = {
    ...settings,
    groups,
    sales: { ...settings.sales, invalid_codes: [code('Family')] },
  }
  const saved = await api().projects.save({ projectId, settingsVersion: 1, settings: changed })
  return { projectId, settingsVersion: saved.settingsVersion }
}

/** A check that ends as a worker would end it. */
async function finishCheck(projectId: string, result: Record<string, unknown>) {
  const { db } = database
  await api().sales.startCheck({ projectId })
  const [job] = await db.select().from(tables.jobs).where(eq(tables.jobs.projectId, projectId))
  await db
    .update(tables.salesChecks)
    .set({ folder: checkFolder, result })
    .where(eq(tables.salesChecks.id, job!.salesCheckId!))
  await setState(db, job!.id, 'succeeded')
}

const now = async (projectId: string) => {
  const { settingsVersion } = await api().projects.get({ id: projectId })
  const { last } = await api().sales.check({ projectId, settingsVersion })
  return { projectId, settingsVersion, checkId: last?.id ?? null }
}

async function allSales(projectId: string) {
  const input = await now(projectId)
  const found = []
  for (let cursor: number | null = 0; cursor !== null; ) {
    const page: Awaited<ReturnType<ReturnType<typeof api>['sales']['list']>> =
      await api().sales.list({ ...input, cursor })
    found.push(...page.sales)
    cursor = page.next
  }
  return found
}

const refusal = async (promise: Promise<unknown>) => {
  const error = await promise.then(
    () => expect.fail('it was allowed'),
    (caught: unknown) => caught as TRPCError,
  )
  return [error.code, error.message]
}

beforeAll(async () => {
  database = await testDatabase()
  services = testApp(database, { VOLUME_PATH: dirname(county) }).services
  const { db } = database
  owner = await addUser(db)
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
  const project = await newProject()
  checked = project.projectId

  const { settings } = await api().projects.get({ id: checked })
  const out = join(dirname(county), checkFolder)
  await mkdir(out)
  const [input, choices] = ['settings.json', 'decisions.json'].map((name) => join(out, name))
  await writeFile(input!, JSON.stringify(settings))
  await writeFile(choices!, '{}')
  await python(script, join(county, 'prepared'), input!, choices!, out)
  const result = JSON.parse(await readFile(join(out, 'check.json'), 'utf8')) as Record<string, unknown>
  await finishCheck(checked, result)

  const rows = await new DuckDB({ volume: out }).query<{
    id: string
    status: string
    model_group: string | null
  }>(`select sale_id as id, status, model_group from read_parquet('${out}/sales.parquet')`)
  worked = new Map(rows.map(({ id, status, model_group: group }) => [id, { status, group }]))
}, 120_000)
afterAll(() => database.close())

describe('after a check', () => {
  it('gives every sale the outcome that the worker did', async () => {
    const sales = await allSales(checked)
    expect(sales).toHaveLength(worked.size)
    const mine = sales.map(({ id, status, group }) => [id, { status, group }] as const)
    // The worker has no group for a sale whose parcel is gone or isn't valued. Nor is there here.
    expect(new Map(mine)).toEqual(worked)

    const flagged = sales.filter(({ status }) => status === 'flagged')
    expect(flagged.length).toBeGreaterThan(0)
    for (const { flags } of flagged) expect(flags[0]).toMatch(/\.$/)
    const used = sales.filter(({ status }) => status === 'used')
    expect(used.every(({ adjustedPrice }) => adjustedPrice! > 0)).toBe(true)
  })

  it('counts, lists and maps the same sales', async () => {
    const input = await now(checked)
    const { groups, noGroup } = await api().sales.counts(input)
    const { groups: found } = (await api().sales.check(input)).last!
    const sales = await allSales(checked)
    for (const { id, counts } of [...groups, { id: null, counts: noGroup }]) {
      const mine = sales.filter(({ group }) => group === id)
      expect(Object.values(counts).reduce((a, b) => a + b, 0)).toBe(mine.length)
      expect(counts.used ?? 0).toBe(mine.filter(({ status }) => status === 'used').length)
    }
    const preview = await api().properties.preview(input)
    expect(preview.groups.map(({ id, parcels }) => [id, parcels])).toEqual(
      groups.map(({ id }) => [id, found[id]!.parcels]),
    )

    const [{ id: group }] = groups as [(typeof groups)[number]]
    const list = await api().sales.list({ ...input, group, status: 'flagged' })
    const flagged = sales.filter((sale) => sale.group === group && sale.status === 'flagged')
    expect(list.sales).toEqual(flagged)
    const map = await api().sales.map({ ...input, group, status: 'flagged' })
    expect(map).toEqual({
      used: [],
      flagged: [...new Set(flagged.map(({ parcelId }) => parcelId))].sort(),
      leftOut: [],
    })
    const { parcelId } = sales[0]!
    const here = await api().sales.list({ ...input, parcelId })
    expect(here.sales).toEqual(sales.filter((sale) => sale.parcelId === parcelId))
  })
})

it("lists what the existing values' ratio studies were made from", async () => {
  const ratios = await api().sales.ratios({ projectId: checked, checkId: null })
  const { evaluate } = (await api().sales.check(await now(checked))).last!
  for (const [id, study] of Object.entries(evaluate!)) {
    const mine = ratios.filter(({ group }) => group === id)
    expect(mine, id).toHaveLength(study.sales)
    const sorted = mine.map(({ value, price }) => value / price).sort((a, b) => a - b)
    const middle = (sorted[Math.floor((sorted.length - 1) / 2)]! + sorted[Math.ceil((sorted.length - 1) / 2)]!) / 2
    expect(study.median!.value).toBeCloseTo(middle, 6)
  }
  const { projectId } = await newProject()
  expect(await api().sales.ratios({ projectId, checkId: null })).toEqual([])
})

describe('deciding on a sale', () => {
  const decide = async (projectId: string, saleId: string, choice: 'keep' | 'exclude' | null) => {
    const { settingsVersion } = await api().projects.get({ id: projectId })
    const decision = choice && { choice, note: 'I know this one' }
    return api().sales.decide({ projectId, settingsVersion, saleId, decision })
  }

  it('overrides codes and flags, but not the other rules, and can be taken back', { timeout: 20_000 }, async () => {
    const before = await allSales(checked)
    const of = (status: string) => before.find((sale) => sale.status === status)!
    const statuses = ['code', 'flagged', 'price', 'several_parcels', 'partial', 'used'] as const
    const chosen = statuses.map(of)
    const again = async () => {
      const input = await now(checked)
      const pages = await Promise.all(
        chosen.map(({ parcelId }) => api().sales.list({ ...input, parcelId })),
      )
      return new Map(pages.flatMap((page) => page.sales).map((sale) => [sale.id, sale]))
    }
    for (const { id } of chosen) await decide(checked, id, 'keep')
    const after = await again()
    const outcomes = chosen.map(({ id, status }) => [status, after.get(id)!.status])
    const kept = Object.fromEntries(outcomes) as Record<string, string>
    // Another rule can still apply to one with a code.
    expect(kept.code).not.toBe('code')
    expect(kept).toMatchObject({
      flagged: 'used',
      price: 'price',
      several_parcels: 'several_parcels',
      partial: 'partial',
      used: 'used',
    })
    expect(after.get(of('used').id)!.decision).toEqual({ choice: 'keep', note: 'I know this one' })

    await decide(checked, of('used').id, 'exclude')
    expect((await again()).get(of('used').id)!.status).toBe('excluded')
    expect((await api().sales.check(await now(checked))).last!.isCurrent).toBe(false)

    for (const { id } of chosen) await decide(checked, id, null)
    const undone = await again()
    expect(chosen.map(({ id }) => undone.get(id))).toEqual(chosen)
    expect((await api().sales.check(await now(checked))).last!.isCurrent).toBe(true)
  })

  it('is for the owner, on the sales of the dataset', async () => {
    const { projectId, settingsVersion } = await newProject()
    const [saleId] = worked.keys()
    const other = as(await addUser(database.db))
    const input = { projectId, settingsVersion, saleId: saleId!, decision: null }
    expect((await refusal(other.sales.decide(input)))[0]).toBe('FORBIDDEN')
    expect((await refusal(other.sales.startCheck({ projectId })))[0]).toBe('FORBIDDEN')
    const missing = api().sales.decide({ ...input, saleId: randomUUID() })
    expect((await refusal(missing))[0]).toBe('NOT_FOUND')
    const late = api().sales.decide({ ...input, settingsVersion: 1 })
    expect((await refusal(late))[0]).toBe('CONFLICT')
    expect(await other.sales.list({ projectId, settingsVersion, checkId: null })).toBeDefined()
  })
})

it("can't be confirmed until sales have been checked as they are", async () => {
  const { projectId } = await newProject()
  const confirm = async (step: 'data' | 'groups' | 'sales' | 'evaluate') => {
    const { settingsVersion } = await api().projects.get({ id: projectId })
    return api().projects.confirm({ projectId, settingsVersion, step })
  }
  await confirm('data')
  await confirm('groups')
  expect((await refusal(confirm('sales')))[1]).toContain('Check sales first')
  expect((await refusal(confirm('evaluate')))[1]).toContain('Sales step first')
  await finishCheck(projectId, { groups: {}, time_index: {}, evaluate: null })
  expect((await confirm('sales')).acceptedSteps).toEqual(['data', 'groups', 'sales'])
  expect((await confirm('evaluate')).acceptedSteps).toContain('evaluate')

  // A note changes no result, but a decision does.
  const [saleId] = worked.keys()
  const { settingsVersion } = await api().projects.get({ id: projectId })
  const input = { projectId, settingsVersion, saleId: saleId! }
  const decided = await api().sales.decide({ ...input, decision: { choice: 'exclude', note: null } })
  expect(decided.acceptedSteps).toEqual(['data', 'groups'])
  expect((await refusal(confirm('sales')))[1]).toContain('Check sales first')
})

it('starts one check at a time, which can be cancelled', async () => {
  const { projectId, settingsVersion } = await newProject()
  const job = async () => (await api().sales.check({ projectId, settingsVersion })).job
  expect(await job()).toBeNull()
  await api().sales.startCheck({ projectId })
  expect(await job()).toMatchObject({ state: 'queued', active: true, error: null })
  expect((await refusal(api().sales.startCheck({ projectId })))[0]).toBe('CONFLICT')
  await api().sales.cancelCheck({ projectId })
  expect(await job()).toMatchObject({ state: 'cancelled', active: false })
})
