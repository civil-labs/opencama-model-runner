import { execFileSync } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync, cpSync } from 'node:fs'
import { join } from 'node:path'
import pg from 'pg'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { testDatabase, type Role, type TestDatabase } from '../test/database.ts'
import { setUpDatabase } from './migrate.ts'

let test: TestDatabase
const clients = {} as Record<Role, pg.Client>
const ids = {
  user: randomUUID(),
  dataset: randomUUID(),
  project: randomUUID(),
  check: randomUUID(),
  run: randomUUID(),
}

beforeAll(async () => {
  test = await testDatabase()
  for (const role of ['migrator', 'backend', 'worker'] as const) {
    clients[role] = new pg.Client({ connectionString: test.url(role) })
    await clients[role].connect()
  }
  const { backend } = clients
  await backend.query(`insert into users (id, issuer, subject) values ($1, 'i', 's')`, [ids.user])
  await backend.query(
    `insert into datasets (id, civil_os_dataset_id, legal_as_of, sales_since, folder)
     values ($1, $1, now(), '2021-01-01', 'd')`,
    [ids.dataset],
  )
  await backend.query(
    `insert into projects (id, name, owner_id, dataset_id, settings) values ($1, 'P', $2, $3, '{}')`,
    [ids.project, ids.user, ids.dataset],
  )
  await backend.query(
    `insert into sales_checks (id, project_id, settings, sale_decisions, inputs_hash, folder)
     values ($1, $2, '{}', '{}', 'h', 'c')`,
    [ids.check, ids.project],
  )
  await backend.query(
    `insert into runs (id, project_id, started_by_id, settings, sale_decisions, folder)
     values ($1, $2, $3, '{}', '{}', 'r')`,
    [ids.run, ids.project, ids.user],
  )
})

afterAll(async () => {
  for (const client of Object.values(clients)) await client.end()
  await test.close()
})

/** Runs a statement and undoes it. */
async function attempt(role: Role, statement: string): Promise<pg.QueryResult> {
  await clients[role].query('begin')
  try {
    return await clients[role].query(statement)
  } finally {
    await clients[role].query('rollback')
  }
}

const job = (columns: string, values: string) =>
  `insert into jobs (queue_job_id, queued_by_id, ${columns}) values (1, '${ids.user}', ${values})`

describe('constraints', () => {
  it.each([
    [
      'two users with one issuer and subject',
      'users_issuer_subject',
      `insert into users (issuer, subject) values ('i', 's')`,
    ],
    [
      'an unknown user status',
      'users_status',
      `insert into users (issuer, subject, status) values ('i', 't', 'asleep')`,
    ],
    [
      'importing one civil-os dataset twice',
      'datasets_civil_os_dataset_id',
      `insert into datasets (civil_os_dataset_id, legal_as_of, sales_since, folder)
       values ('${ids.dataset}', now(), '2021-01-01', 'x')`,
    ],
    ['an unknown dataset status', 'datasets_status', `update datasets set status = 'lost'`],
    ['a ready dataset with no summary', 'datasets_ready', `update datasets set status = 'ready'`],
    ['a blank project name', 'projects_name', `update projects set name = ' '`],
    [
      'an unknown accepted step',
      'projects_accepted_steps',
      `update projects set accepted_steps = '{data,lunch}'`,
    ],
    [
      'an unknown sale choice',
      'sale_decisions_choice',
      `insert into sale_decisions (project_id, sale_id, choice)
       values ('${ids.project}', gen_random_uuid(), 'maybe')`,
    ],
    ['an unknown job kind', 'jobs_kind', job('kind', `'lunch'`)],
    ['an import with no dataset', 'jobs_subject', job('kind', `'import_dataset'`)],
    [
      'a run job with no run',
      'jobs_subject',
      job('kind, project_id', `'run_models', '${ids.project}'`),
    ],
    [
      'a sales check job that is also a run',
      'jobs_subject',
      job(
        'kind, project_id, sales_check_id, run_id',
        `'check_sales', '${ids.project}', '${ids.check}', '${ids.run}'`,
      ),
    ],
    [
      'progress over 1',
      'jobs_progress',
      job('kind, dataset_id, progress_fraction', `'import_dataset', '${ids.dataset}', 1.5`),
    ],
  ])('refuse %s', async (_, constraint, statement) => {
    await expect(attempt('backend', statement)).rejects.toMatchObject({ constraint })
  })

  it('allow a job of each kind', async () => {
    for (const statement of [
      job('kind, dataset_id', `'import_dataset', '${ids.dataset}'`),
      job(
        'kind, project_id, sales_check_id',
        `'check_sales', '${ids.project}', '${ids.check}'`,
      ),
      job('kind, project_id, run_id', `'run_models', '${ids.project}', '${ids.run}'`),
    ]) {
      expect((await attempt('backend', statement)).rowCount).toBe(1)
    }
  })
})

describe('roles', () => {
  const denied = { code: '42501' }

  it.each(['users', 'sessions', 'projects', 'sale_decisions'])(
    "keep the worker out of %s",
    async (table) => {
      await expect(attempt('worker', `select from ${table}`)).rejects.toMatchObject(denied)
    },
  )

  it('let the worker write what a job produces, and nothing else', async () => {
    for (const statement of [
      `update datasets set status = 'importing'`,
      `update sales_checks set result = '{}'`,
      `update runs set result = '{}'`,
      `update jobs set progress_stage = 'model'`,
      `insert into run_metrics (run_id, model_group, model, sales_set, sales)
       values ('${ids.run}', 'g', 'mra', 'holdout', 1)`,
    ]) {
      await attempt('worker', statement)
    }
    for (const statement of [
      `insert into datasets default values`,
      `delete from runs`,
      job('kind, dataset_id', `'import_dataset', '${ids.dataset}'`),
    ]) {
      await expect(attempt('worker', statement)).rejects.toMatchObject(denied)
    }
  })

  it.each(['backend', 'worker'] as const)('keep the %s from changing tables', async (role) => {
    await expect(attempt(role, 'create table t ()')).rejects.toMatchObject(denied)
    await expect(attempt(role, 'drop table runs')).rejects.toMatchObject(denied)
  })

  it('let the backend queue a job, and the worker take and finish it', async () => {
    const added = await clients.backend.query<{ id: string }>(
      `select (procrastinate_defer_jobs_v2(array[
         row('model-runner', 'run_models', 0, null, null, '{}', null, 'ordered')
         ::procrastinate_job_to_defer_v2]))[1] as id`,
    )
    const id = added.rows[0]!.id
    const worker = await clients.worker.query<{ id: string }>(
      'insert into procrastinate_workers default values returning id',
    )
    await clients.worker.query('select procrastinate_fetch_job_v2($1, $2)', [
      '{model-runner}',
      worker.rows[0]!.id,
    ])
    await clients.worker.query(`select procrastinate_finish_job_v1($1, 'succeeded', false)`, [id])
    const { rows } = await clients.backend.query(
      'select status from procrastinate_jobs where id = $1',
      [id],
    )
    expect(rows).toEqual([{ status: 'succeeded' }])
  })
})

it('changes nothing when setup runs again, even twice at once', async () => {
  const count = async () => {
    const { rows } = await clients.migrator.query(
      `select (select count(*) from drizzle.__drizzle_migrations) as migrations,
              (select count(*) from users) as users`,
    )
    return rows as unknown[]
  }
  const before = await count()
  await Promise.all([setUpDatabase(test.url('migrator')), setUpDatabase(test.url('migrator'))])
  expect(await count()).toEqual(before)
})

it('has a migration for everything in the schema (run pnpm db:generate)', () => {
  // Inside the package, so that drizzle-kit finds what the schema imports.
  const folder = mkdtempSync('migrations-check-')
  try {
    cpSync('migrations', folder, { recursive: true })
    const config = join(folder, 'drizzle.config.json')
    writeFileSync(
      config,
      JSON.stringify({
        dialect: 'postgresql',
        schema: './src/db/schema.ts',
        out: `./${folder}`,
        casing: 'snake_case',
      }),
    )
    execFileSync('pnpm', ['exec', 'drizzle-kit', 'generate', `--config=${config}`], {
      stdio: 'pipe',
    })
    const files = (from: string) => readdirSync(from).filter((name) => name.endsWith('.sql'))
    expect(files(folder)).toEqual(files('migrations'))
    for (const name of files(folder)) {
      expect(readFileSync(join(folder, name), 'utf8')).toBe(
        readFileSync(join('migrations', name), 'utf8'),
      )
    }
  } finally {
    rmSync(folder, { recursive: true })
  }
})
