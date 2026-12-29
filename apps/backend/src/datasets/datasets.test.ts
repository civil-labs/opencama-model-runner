import { randomUUID } from 'node:crypto'
import { mkdtemp, readdir, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { eq } from 'drizzle-orm'
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest'
import { tables } from '../db/index.ts'
import { testApp } from '../test/app.ts'
import { APP_URL, Browser } from '../test/browser.ts'
import { testDatabase, type TestDatabase } from '../test/database.ts'
import { DEMO_CLIENT, DEMO_SCOPE, testStandIn, type TestStandIn } from '../test/stand-in.ts'
import { failInterrupted, INTERRUPTED } from './index.ts'

let database: TestDatabase
let standIn: TestStandIn
let volume: string
let app: ReturnType<typeof testApp>
let browser: Browser

beforeAll(async () => {
  ;[database, standIn] = await Promise.all([testDatabase(), testStandIn()])
  volume = await mkdtemp(join(tmpdir(), 'model-runner-volume-'))
  app = testApp(database, {
    APP_URL,
    VOLUME_PATH: volume,
    CIVIL_OS_URL: standIn.url,
    OIDC_CLIENT_ID: DEMO_CLIENT.id,
    OIDC_CLIENT_SECRET: DEMO_CLIENT.secret,
    OIDC_SCOPE: DEMO_SCOPE,
  })
  browser = new Browser(app.app)
  await browser.signIn()
})
afterAll(async () => {
  await Promise.all([database.close(), standIn.close()])
  await rm(volume, { recursive: true })
})
beforeEach(() => {
  app.lines.length = 0
  app.imported.length = 0
  standIn.calls.length = 0
})
afterEach(async () => {
  Object.assign(standIn.faults, {
    expiredUrls: 0,
    wrongChecksum: false,
    truncated: false,
    noJobRunner: false,
    unavailable: false,
    operationFails: false,
  })
  await database.db.delete(tables.datasets)
})

async function data<T>(response: Response): Promise<T> {
  const body = (await response.json()) as { result?: { data: T } }
  if (!body.result) throw new Error(JSON.stringify(body))
  return body.result.data
}

interface Status {
  id: string
  status: string
  error: string | null
}

const bringIn = async () =>
  data<{ id: string }>(
    await browser.mutate('datasets.import', { civilOsDatasetId: standIn.datasetId }),
  )

/** Waits for a download to end, one way or the other. */
async function ended(id: string): Promise<Status> {
  let found!: Status
  await expect
    .poll(
      async () => {
        found = await data<Status>(await browser.query('datasets.get', { id }))
        return found.status === 'failed' || app.imported.includes(id)
      },
      { timeout: 10_000 },
    )
    .toBe(true)
  return found
}

describe('listing', () => {
  it("shows civil-os's datasets, with the user's token and the request's trace", async () => {
    const traceId = '4bf92f3577b34da6a3ce929d0e0e4736'
    const response = await browser.request('/api/trpc/datasets.list', {
      headers: { traceparent: `00-${traceId}-00f067aa0ba902b7-01` },
    })
    expect(await data(response)).toMatchObject({
      datasets: [{ civilOsDatasetId: standIn.datasetId, hasValuation: true, here: null }],
      next: null,
    })
    expect(standIn.calls[0]!.authorization).toMatch(/^Bearer ey/)
    expect(standIn.calls[0]!.traceparent).toContain(traceId)
  })

  it('has the valuations that a new one can carry', async () => {
    const found = await data<object[]>(await browser.query('datasets.valuations'))
    expect(found).toEqual([
      { id: '6d1f5c1e-0000-4000-8000-000000000002', valuedAt: '2026-01-01T00:00:00.000Z' },
    ])
  })

  it('says so when civil-os does not answer, and logs which call it was', async () => {
    standIn.faults.unavailable = true
    const response = await browser.query('datasets.list')
    expect(response.status).toBe(503)
    expect(app.records()[0]).toMatchObject({
      severityText: 'WARN',
      attributes: {
        'rpc.method': 'civil.public.modeling.v1.ModelingDatasetsService/ListModelingDatasets',
        'rpc.response.status_code': 'Unavailable',
      },
    })
  })
})

describe('asking for a new one', () => {
  const request = { salesSince: '2021-01-01T00:00:00Z' }

  it('is followed until it is finished', async () => {
    const response = await browser.mutate('datasets.request', request)
    const { operationId } = await data<{ operationId: string }>(response)
    const follow = async () =>
      data<{ state: string; civilOsDatasetId: string | null }>(
        await browser.query('datasets.operation', { id: operationId }),
      )
    expect((await follow()).civilOsDatasetId).toBeNull()
    await expect.poll(async () => (await follow()).state).toBe('succeeded')
    const { datasets } = await data<{ datasets: { civilOsDatasetId: string }[] }>(
      await browser.query('datasets.list'),
    )
    expect(datasets[0]!.civilOsDatasetId).toBe((await follow()).civilOsDatasetId)
  })

  it('can fail in civil-os', async () => {
    standIn.faults.operationFails = true
    const { operationId } = await data<{ operationId: string }>(
      await browser.mutate('datasets.request', request),
    )
    await expect
      .poll(async () => data(await browser.query('datasets.operation', { id: operationId })))
      .toMatchObject({ state: 'failed', done: true, civilOsDatasetId: null })
  })

  it('explains a civil-os without a job runner', async () => {
    standIn.faults.noJobRunner = true
    const response = await browser.mutate('datasets.request', request)
    expect(response.status).toBe(503)
    expect(await response.text()).toContain('without its job runner')
  })
})

describe('bringing one in', () => {
  it('downloads and checks every file, then queues the import', async () => {
    const { id } = await bringIn()
    expect((await ended(id)).error).toBeNull()
    const folder = join(volume, 'datasets', id, 'files')
    expect((await readdir(folder)).sort()).toEqual([
      'improvement_values.parquet',
      'manifest.json',
      'parcel_values.parquet',
      'parcels.parquet',
      'sales.parquet',
    ])
    expect(await readFile(join(folder, 'sales.parquet'), 'utf8')).toBe('sales'.repeat(5000))
    expect(app.imported).toEqual([id])

    // Nothing that would let someone else download it, and nothing of the user's.
    const logged = app.lines.join('')
    for (const secret of ['signature', '/files/', 'Bearer', 'eyJ', 'alex@']) {
      expect(logged).not.toContain(secret)
    }
  })

  it('happens once for two people at once', async () => {
    const [a, b] = await Promise.all([bringIn(), bringIn()])
    expect(a.id).toBe(b.id)
    await ended(a.id)
    expect(app.imported).toEqual([a.id])
    const urls = standIn.calls.filter(({ method }) => method === 'GetModelingDatasetDownloadUrls')
    expect(urls).toHaveLength(1)
  })

  it('asks for new URLs when they have expired', async () => {
    standIn.faults.expiredUrls = 2
    const { id } = await bringIn()
    expect((await ended(id)).status).toBe('downloading')
    expect(app.imported).toEqual([id])
  })

  it('gives up when they keep expiring', async () => {
    standIn.faults.expiredUrls = 100
    const { id } = await bringIn()
    expect(await ended(id)).toMatchObject({
      status: 'failed',
      error: expect.stringContaining("didn't answer") as string,
    })
  })

  it.each(['wrongChecksum', 'truncated'] as const)(
    'refuses a file with a fault (%s), and can be tried again',
    async (fault) => {
      standIn.faults[fault] = true
      const { id } = await bringIn()
      expect(await ended(id)).toMatchObject({
        status: 'failed',
        error: expect.stringContaining("didn't arrive") as string,
      })
      expect(await readdir(join(volume, 'datasets', id))).toEqual([])
      expect(app.imported).toEqual([])

      standIn.faults[fault] = false
      expect((await bringIn()).id).toBe(id)
      expect((await ended(id)).error).toBeNull()
      expect(app.imported).toEqual([id])
    },
  )

  it("refuses one that civil-os doesn't have", async () => {
    const response = await browser.mutate('datasets.import', { civilOsDatasetId: randomUUID() })
    expect(response.status).toBe(404)
    expect(await database.db.select().from(tables.datasets)).toEqual([])
  })

  it('never puts a signed URL in an answer', async () => {
    standIn.faults.wrongChecksum = true
    const { id } = await bringIn()
    await ended(id)
    const answer = await (await browser.query('datasets.get', { id })).text()
    expect(answer).not.toMatch(/https?:|signature|expires/)
  })
})

it('fails a download that a restart interrupted', async () => {
  const [dataset] = await database.db
    .insert(tables.datasets)
    .values({
      civilOsDatasetId: randomUUID(),
      legalAsOf: new Date(),
      salesSince: '2021-01-01',
      folder: 'd',
    })
    .returning()
  await failInterrupted(database)
  const [found] = await database.db
    .select()
    .from(tables.datasets)
    .where(eq(tables.datasets.id, dataset!.id))
  expect(found).toMatchObject({ status: 'failed', error: INTERRUPTED })
})
