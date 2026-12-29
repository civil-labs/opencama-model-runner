import { randomUUID } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { projectSettings, type Step } from '@model-runner/contracts'
import { eq, sql } from 'drizzle-orm'
import { tables, type Database } from '../db/index.ts'

const example = new URL(
  '../../../../packages/contracts/examples/project-settings.json',
  import.meta.url,
)
const examples = JSON.parse(readFileSync(example, 'utf8')) as {
  accepted: { name: string; settings: unknown }[]
}
export const exampleSettings = projectSettings.parse(examples.accepted[0]!.settings)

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
    legalAsOf: new Date('2026-01-01'),
    salesSince: '2021-01-01',
    status,
    folder: `datasets/${id}`,
    ...(status === 'ready' && { summary: {} }),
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
