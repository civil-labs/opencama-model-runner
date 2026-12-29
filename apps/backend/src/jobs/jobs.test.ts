import { randomUUID } from 'node:crypto'
import { eq, sql } from 'drizzle-orm'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import { tables } from '../db/index.ts'
import { newSpan, traceparentOf, withTrace } from '../logging/trace.ts'
import { testApp } from '../test/app.ts'
import { testDatabase, type TestDatabase } from '../test/database.ts'
import { addDataset, addProject, addUser, exampleSettings, setState } from '../test/rows.ts'
import { salesCheckInputs } from './inputs.ts'
import {
  addJob,
  cancelJob,
  failLostJobs,
  getJob,
  JobRefused,
  lastSalesCheck,
  LOST_WORKER,
} from './index.ts'

let database: TestDatabase
let userId: string
beforeAll(async () => {
  database = await testDatabase()
  userId = await addUser(database.db)
})
afterAll(() => database.close())

const services = () => testApp(database)
const count = async (table: 'jobs' | 'procrastinate_jobs' | 'runs' | 'sales_checks') => {
  const { rows } = await database.db.execute<{ n: number }>(
    sql`select count(*)::int as n from ${sql.identifier(table)}`,
  )
  return rows[0]!.n
}

describe('adding a job', () => {
  it('queues it with its trace, and gives the queue only its ID', async () => {
    const { services: s, records } = services()
    const datasetId = await addDataset(database.db, 'downloading')
    const span = newSpan(undefined)
    const id = await withTrace(span, () => addJob(s, { kind: 'import_dataset', datasetId, userId }))
    expect(await getJob(s, id)).toMatchObject({
      kind: 'import_dataset',
      state: 'queued',
      datasetId,
      progress: null,
      error: null,
    })
    const [row] = await database.db.select().from(tables.jobs).where(eq(tables.jobs.id, id))
    expect(row!.traceparent).toBe(traceparentOf(span))
    const queued = await database.db.execute(
      sql`select args from procrastinate_jobs where id = ${row!.queueJobId}`,
    )
    expect(queued.rows).toEqual([{ args: { job_id: id } }])
    const [dataset] = await database.db
      .select()
      .from(tables.datasets)
      .where(eq(tables.datasets.id, datasetId))
    expect(dataset!.status).toBe('importing')
    expect(records()[0]).toMatchObject({
      eventName: 'model_runner.job.queued',
      attributes: { 'model_runner.job.id': id },
    })
  })

  it('freezes the settings and decisions it runs with', async () => {
    const { services: s } = services()
    const projectId = await addProject(database.db, userId)
    const saleId = randomUUID()
    await database.db.insert(tables.saleDecisions).values({ projectId, saleId, choice: 'keep' })
    await addJob(s, { kind: 'check_sales', projectId, userId })
    await database.db.delete(tables.saleDecisions)
    const [check] = await database.db
      .select()
      .from(tables.salesChecks)
      .where(eq(tables.salesChecks.projectId, projectId))
    expect(check!.settings).toEqual(exampleSettings)
    expect(check!.saleDecisions).toEqual({ [saleId]: 'keep' })
  })

  it('saves nothing when a part of it fails', async () => {
    const { services: s } = services()
    const projectId = await addProject(database.db, userId)
    const before = [
      await count('jobs'),
      await count('procrastinate_jobs'),
      await count('sales_checks'),
    ]
    // No such user, which only the last insert notices.
    const job = { kind: 'check_sales', projectId, userId: randomUUID() } as const
    await expect(addJob(s, job)).rejects.toThrow()
    expect([
      await count('jobs'),
      await count('procrastinate_jobs'),
      await count('sales_checks'),
    ]).toEqual(before)
  })

  it('adds one job for two requests at once, and another once it has finished', async () => {
    const { services: s } = services()
    const projectId = await addProject(database.db, userId)
    const job = { kind: 'check_sales', projectId, userId } as const
    const results = await Promise.allSettled([addJob(s, job), addJob(s, job), addJob(s, job)])
    const added = results.filter((r) => r.status === 'fulfilled')
    expect(added).toHaveLength(1)
    for (const r of results) {
      if (r.status === 'rejected') expect(r.reason).toMatchObject({ reason: 'already_active' })
    }
    await setState(database.db, added[0]!.value, 'succeeded')
    await addJob(s, job)
  })

  it('refuses a project with no groups, and one that does not exist', async () => {
    const { services: s } = services()
    const projectId = await addProject(database.db, userId, { groups: [] })
    const add = (id: string) => addJob(s, { kind: 'check_sales', projectId: id, userId })
    await expect(add(projectId)).rejects.toMatchObject({ reason: 'not_ready' })
    await expect(add(randomUUID())).rejects.toMatchObject({ reason: 'not_found' })
  })

  it('refuses to import a dataset twice', async () => {
    const { services: s } = services()
    const datasetId = await addDataset(database.db)
    const add = addJob(s, { kind: 'import_dataset', datasetId, userId })
    await expect(add).rejects.toMatchObject({ reason: 'not_ready' })
  })
})

describe('running models', () => {
  const accepted = ['data', 'groups', 'sales', 'variables'] as const

  it('needs the steps before it', async () => {
    const { services: s } = services()
    const projectId = await addProject(database.db, userId, { accepted: ['data', 'groups'] })
    await expect(addJob(s, { kind: 'run_models', projectId, userId })).rejects.toThrow(/Confirm/)
  })

  it('needs a finished sales check of the same settings', async () => {
    const { services: s } = services()
    const projectId = await addProject(database.db, userId, { accepted: [...accepted] })
    const run = () => addJob(s, { kind: 'run_models', projectId, userId, name: 'First' })
    await expect(run()).rejects.toThrow(/out of date/)
    const check = await addJob(s, { kind: 'check_sales', projectId, userId })
    await expect(run()).rejects.toThrow(/out of date/)
    await setState(database.db, check, 'succeeded')
    expect(await lastSalesCheck(database.db, projectId)).toBeDefined()

    const saleId = randomUUID()
    await database.db.insert(tables.saleDecisions).values({ projectId, saleId, choice: 'exclude' })
    await expect(run()).rejects.toThrow(/out of date/)
    await database.db.delete(tables.saleDecisions)

    const id = await run()
    const job = await getJob(s, id)
    const [saved] = await database.db.select().from(tables.runs)
    expect(saved).toMatchObject({ id: job!.runId, name: 'First', startedById: userId })
  })
})

describe('what a sales check depends on', () => {
  const [group, ...others] = exampleSettings.groups
  const changed = (change: object) =>
    salesCheckInputs({ ...exampleSettings, groups: [{ ...group!, ...change }, ...others] }, {})
  const same = salesCheckInputs(exampleSettings, {})

  it("isn't a group's name, color, variables or models", () => {
    expect(changed({ name: 'X', color: '#000000', ml_variables: [], engines: [] })).toBe(same)
  })

  it.each([{ time_adjustment: !group!.time_adjustment }, { match: 'any' }, { id: 'other' }])(
    'is %j',
    (change) => {
      expect(changed(change)).not.toBe(same)
    },
  )

  it("doesn't depend on the order of keys, which jsonb doesn't keep", () => {
    const reversed = Object.fromEntries(Object.entries(exampleSettings).reverse())
    expect(salesCheckInputs(reversed as typeof exampleSettings, {})).toBe(same)
    expect(salesCheckInputs(exampleSettings, { b: 'keep', a: 'exclude' })).toBe(
      salesCheckInputs(exampleSettings, { a: 'exclude', b: 'keep' }),
    )
  })
})

describe('cancelling', () => {
  it('ends a waiting job at once', async () => {
    const { services: s } = services()
    const datasetId = await addDataset(database.db, 'downloading')
    const id = await addJob(s, { kind: 'import_dataset', datasetId, userId })
    await cancelJob(s, id)
    expect(await getJob(s, id)).toMatchObject({
      state: 'cancelled',
      finishedAt: expect.any(Date) as Date,
    })
    // So it can be tried again.
    await addJob(s, { kind: 'import_dataset', datasetId, userId })
  })

  it('asks the worker to stop a running one', async () => {
    const { services: s } = services()
    const projectId = await addProject(database.db, userId)
    const id = await addJob(s, { kind: 'check_sales', projectId, userId })
    await setState(database.db, id, 'doing')
    await cancelJob(s, id)
    expect(await getJob(s, id)).toMatchObject({ state: 'running', finishedAt: null })
    const { rows } = await database.db.execute(
      sql`select abort_requested from procrastinate_jobs q
          join jobs j on j.queue_job_id = q.id where j.id = ${id}`,
    )
    expect(rows).toEqual([{ abort_requested: true }])
  })

  it('leaves a finished one as it is', async () => {
    const { services: s } = services()
    const projectId = await addProject(database.db, userId)
    const id = await addJob(s, { kind: 'check_sales', projectId, userId })
    await setState(database.db, id, 'succeeded')
    await cancelJob(s, id)
    expect((await getJob(s, id))!.state).toBe('succeeded')
  })

  it('refuses a job that does not exist', async () => {
    await expect(cancelJob(services().services, randomUUID())).rejects.toThrow(JobRefused)
  })
})

describe("a lost worker's job", () => {
  it('fails when someone looks at it, with no worker left', async () => {
    const { services: s, records } = services()
    const datasetId = await addDataset(database.db, 'downloading')
    const id = await addJob(s, { kind: 'import_dataset', datasetId, userId })
    await setState(database.db, id, 'doing', 59)
    expect((await getJob(s, id))!.state).toBe('running')
    await setState(database.db, id, 'doing', 61)
    expect(await getJob(s, id)).toMatchObject({ state: 'failed', error: LOST_WORKER })
    expect(records().at(-1)).toMatchObject({ eventName: 'model_runner.job.lost' })
    expect(await failLostJobs(s)).toEqual([])
    await addJob(s, { kind: 'import_dataset', datasetId, userId })
  })

  it("doesn't block a new one", async () => {
    const { services: s } = services()
    const projectId = await addProject(database.db, userId)
    const job = { kind: 'check_sales', projectId, userId } as const
    await setState(database.db, await addJob(s, job), 'doing', 61)
    await addJob(s, job)
  })
})

vi.setConfig({ testTimeout: 15_000 })
