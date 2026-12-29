/** Projects on the synthetic county, through the API. */
import { randomUUID } from 'node:crypto'
import { readFile } from 'node:fs/promises'
import { basename, dirname, join } from 'node:path'
import type { ProjectSettings } from '@model-runner/contracts'
import type { TRPCError } from '@trpc/server'
import { eq } from 'drizzle-orm'
import { expect, inject } from 'vitest'
import { appRouter } from '../api/router.ts'
import type { CivilOs } from '../civil-os/client.ts'
import { datasetSummary } from '../datasets/summary.ts'
import { tables, type Database } from '../db/index.ts'
import { testApp } from './app.ts'
import type { TestDatabase } from './database.ts'
import { setState } from './rows.ts'

const county = inject('county')
/** The volume that the county is on. */
export const volume = dirname(county)
export const prepared = join(county, 'prepared')

/** One set of services for all calls, since each has a DuckDB to start. */
export function countyApi(database: TestDatabase) {
  const { services } = testApp(database, { VOLUME_PATH: volume })
  return (id: string) =>
    appRouter.createCaller({
      ...services,
      civilOs: {} as CivilOs,
      session: { idHash: 'h', user: { id, name: null, email: null } },
    })
}
export type Api = ReturnType<ReturnType<typeof countyApi>>

export async function addCounty(db: Database): Promise<string> {
  const written = await readFile(join(prepared, 'dataset.json'), 'utf8')
  const summary = datasetSummary.parse(JSON.parse(written))
  const id = randomUUID()
  await db.insert(tables.datasets).values({
    id,
    civilOsDatasetId: randomUUID(),
    legalAsOf: new Date(summary.legal_as_of),
    salesSince: '2020-01-01',
    status: 'ready',
    folder: basename(county),
    summary,
  })
  return id
}

/** With the suggested groups, and one code that leaves sales out. */
export async function newCountyProject(
  api: Api,
  datasetId: string,
  change = (settings: ProjectSettings) => settings,
): Promise<{ projectId: string; settingsVersion: number }> {
  const timeZone = 'America/New_York'
  const { id: projectId } = await api.projects.create({ name: 'P', datasetId, timeZone })
  const groups = await api.properties.suggestions({ projectId })
  const { settings, dataset } = await api.projects.get({ id: projectId })
  const code = (name: string) => dataset.summary.transfer_codes.find((c) => c.name === name)!.id
  const sales = { ...settings.sales, invalid_codes: [code('Family')] }
  const changed = change({ ...settings, groups, sales })
  const saved = await api.projects.save({ projectId, settingsVersion: 1, settings: changed })
  return { projectId, settingsVersion: saved.settingsVersion }
}

/** A check that ends as a worker would end it. */
export async function finishCheck(
  db: Database,
  api: Api,
  projectId: string,
  result: Record<string, unknown> = { groups: {}, time_index: {}, evaluate: null },
  folder = `${basename(county)}/check`,
) {
  await api.sales.startCheck({ projectId })
  const [job] = await db.select().from(tables.jobs).where(eq(tables.jobs.projectId, projectId))
  await db
    .update(tables.salesChecks)
    .set({ folder, result })
    .where(eq(tables.salesChecks.id, job!.salesCheckId!))
  await setState(db, job!.id, 'succeeded')
}

/** The code and message of a call that must fail. */
export const refusal = async (promise: Promise<unknown>) => {
  const error = await promise.then(
    () => expect.fail('it was allowed'),
    (caught: unknown) => caught as TRPCError,
  )
  return [error.code, error.message]
}
