import { randomUUID } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { projectSettings, type Step } from '@model-runner/contracts'
import { eq, sql } from 'drizzle-orm'
import type { DatasetSummary } from '../datasets/summary.ts'
import { tables, type Database } from '../db/index.ts'

const example = new URL(
  '../../../../packages/contracts/examples/project-settings.json',
  import.meta.url,
)
const examples = JSON.parse(readFileSync(example, 'utf8')) as {
  accepted: { name: string; settings: unknown }[]
}
export const exampleSettings = projectSettings.parse(examples.accepted[0]!.settings)

const field = (
  name: string,
  type: 'number' | 'text' | 'boolean',
  { building = false, area = false } = {},
) => ({ name, label: name, type, building, area })

export const exampleSummary: DatasetSummary = {
  legal_as_of: '2026-01-01T05:00:00Z',
  sales_since: '2021-01-01T05:00:00Z',
  has_valuation: true,
  counts: { parcels: 3, buildings: 2, sales: 1 },
  problems: {
    no_shape: 0,
    no_land_area: 0,
    no_neighborhood: 0,
    no_building_size: 0,
    sale_without_parcel: 0,
    sale_of_retired_parcel: 0,
  },
  fields: [
    field('land_use', 'text'),
    field('land_area_sq_m', 'number', { area: true }),
    field('is_vacant', 'boolean'),
    field('bldg_type', 'text', { building: true }),
    field('bldg_area_sq_m', 'number', { building: true, area: true }),
    field('latitude', 'number'),
  ],
  neighborhood_definitions: [
    { id: '0811c325-175e-595d-ae6d-2bbb516f9f01', name: 'Assessor', column: 'neighborhood_a' },
  ],
  transfer_codes: [],
}

export async function addUser(db: Database): Promise<string> {
  const [user] = await db
    .insert(tables.users)
    .values({ issuer: 'https://idp.example.com', subject: randomUUID() })
    .returning()
  return user!.id
}

export async function addDataset(
  db: Database,
  status: 'downloading' | 'ready' = 'ready',
): Promise<string> {
  const id = randomUUID()
  await db.insert(tables.datasets).values({
    id,
    civilOsDatasetId: randomUUID(),
    legalAsOf: new Date(exampleSummary.legal_as_of),
    salesSince: '2021-01-01',
    status,
    folder: `datasets/${id}`,
    ...(status === 'ready' && { summary: { ...exampleSummary } }),
  })
  return id
}

export async function addProject(
  db: Database,
  owner: string,
  { accepted = [] as Step[], groups = exampleSettings.groups } = {},
): Promise<string> {
  const [project] = await db
    .insert(tables.projects)
    .values({
      name: 'Test project',
      ownerId: owner,
      datasetId: await addDataset(db),
      settings: { ...exampleSettings, groups },
      acceptedSteps: accepted,
    })
    .returning()
  return project!.id
}

/** Puts a job in a state as a worker would. */
export async function setState(
  db: Database,
  jobId: string,
  status: 'doing' | 'succeeded' | 'failed',
  heartbeatAge = 0,
): Promise<void> {
  const [job] = await db.select().from(tables.jobs).where(eq(tables.jobs.id, jobId))
  await db.execute(sql`
    with worker as (
      insert into procrastinate_workers (last_heartbeat)
      values (now() - make_interval(secs => ${heartbeatAge})) returning id
    )
    update procrastinate_jobs
    set status = ${status}::procrastinate_job_status, worker_id = (select id from worker)
    where id = ${job!.queueJobId}`)
}
