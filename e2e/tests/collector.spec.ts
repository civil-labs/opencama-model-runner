/** A real OpenTelemetry Collector reads what both apps wrote while the browser test ran. */
import { chmod, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { expect, test } from '@playwright/test'
import { compose, docker } from './compose.ts'

const IMAGE =
  'otel/opentelemetry-collector-contrib:0.167.0@sha256:f563e1c93442c64c14b6922c9ec92ef611b74af509987e17014e685d64f2b8d0'
const APPS = ['setup', 'backend', 'worker']

interface Value {
  stringValue?: string
  intValue?: string
}
interface Collected {
  resourceLogs: {
    resource: { attributes: { key: string; value: Value }[] }
    scopeLogs: {
      logRecords: {
        traceId?: string
        eventName?: string
        attributes?: { key: string; value: Value }[]
      }[]
    }[]
  }[]
}

let logs: string
test.beforeAll(async () => {
  logs = await mkdtemp(join(tmpdir(), 'model-runner-logs-'))
  // The collector's image has a user of its own.
  await chmod(logs, 0o777)
})
test.afterAll(() => rm(logs, { recursive: true }))

const attribute = (from: { key: string; value: Value }[] | undefined, name: string) =>
  from?.find(({ key }) => key === name)?.value.stringValue

async function collected() {
  const text = await readFile(join(logs, 'collected.json'), 'utf8').catch(() => '')
  // The last line may still be on its way.
  const lines = text.split('\n').slice(0, -1)
  return lines.flatMap((line) =>
    (JSON.parse(line) as Collected).resourceLogs.flatMap(({ resource, scopeLogs }) =>
      scopeLogs.flatMap(({ logRecords }) =>
        logRecords.map(({ traceId, eventName, attributes }) => ({
          traceId,
          event: eventName,
          service: attribute(resource.attributes, 'service.name'),
          jobId: attribute(attributes, 'model_runner.job.id'),
          kind: attribute(attributes, 'model_runner.job.kind'),
          path: attribute(attributes, 'url.path'),
        })),
      ),
    ),
  )
}

test("reads every line, and finds a run's request and job by one trace ID", async () => {
  test.setTimeout(2 * 60_000)
  let written = 0
  for (const app of APPS) {
    const lines = await compose('logs', '--no-log-prefix', '--no-color', app)
    await writeFile(join(logs, `${app}.jsonl`), lines)
    written += lines.split('\n').filter(Boolean).length
  }
  expect(written).toBeGreaterThan(100)

  const config = fileURLToPath(new URL('../collector.yaml', import.meta.url))
  const container = await docker(
    ...['run', '--detach', '--network', 'none', '--volume', `${logs}:/logs`],
    ...['--volume', `${config}:/etc/otelcol-contrib/config.yaml:ro`, IMAGE],
  )
  try {
    await expect.poll(async () => (await collected()).length, { timeout: 60_000 }).toBe(written)
  } finally {
    await docker('rm', '--force', container.trim())
  }

  const records = await collected()
  const queued = records.filter(
    ({ event, kind }) => event === 'model_runner.job.queued' && kind === 'run_models',
  )
  // One was cancelled and one finished.
  const endings = ['model_runner.job.cancelled', 'model_runner.job.finished']
  expect(queued).toHaveLength(endings.length)
  for (const [i, { traceId, jobId }] of queued.entries()) {
    expect(traceId).toMatch(/^[0-9a-f]{32}$/)
    const mine = records.filter((record) => record.traceId === traceId)
    const about = (event: string, service: string) =>
      expect(mine).toContainEqual(expect.objectContaining({ event, service, jobId }))
    expect(mine).toContainEqual(
      expect.objectContaining({
        event: 'model_runner.request.finished',
        service: 'model-runner-backend',
        path: '/api/trpc/runs.start',
      }),
    )
    about('model_runner.job.queued', 'model-runner-backend')
    about('model_runner.job.started', 'model-runner-worker')
    about(endings[i]!, 'model-runner-worker')
    // And every record about the job is there.
    const ofJob = records.filter((record) => record.jobId === jobId)
    expect(ofJob.every((record) => record.traceId === traceId)).toBe(true)
  }
})
