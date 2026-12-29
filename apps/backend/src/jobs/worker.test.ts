/** A job added here, done by the real Python worker. It needs uv and the worker's packages. */
import { spawn } from 'node:child_process'
import { mkdtemp, rename, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { eq } from 'drizzle-orm'
import { expect, it } from 'vitest'
import { tables } from '../db/index.ts'
import { newSpan, withTrace } from '../logging/trace.ts'
import { parseLine, testApp } from '../test/app.ts'
import { testDatabase } from '../test/database.ts'
import { addDataset, addUser } from '../test/rows.ts'
import { addJob, getJob, isFinished } from './index.ts'

const project = fileURLToPath(new URL('../../../worker', import.meta.url))

function python(...args: string[]) {
  const command = ['run', '--project', project, '--locked', 'python', '-m', 'model_runner_worker']
  return (env: Record<string, string> = {}) =>
    spawn('uv', [...command, ...args], {
      env: { ...process.env, ...env },
      stdio: ['ignore', 'pipe', 'inherit'],
    })
}

const exit = (child: ReturnType<typeof spawn>) =>
  new Promise<number | null>((done) => child.once('exit', done))

it('is imported by a worker, under the trace that queued it', { timeout: 90_000 }, async () => {
  const database = await testDatabase()
  const volume = await mkdtemp(join(tmpdir(), 'model-runner-'))
  const { services } = testApp(database)
  const datasetId = await addDataset(database.db, 'downloading')
  const folder = join(volume, 'datasets', datasetId)
  // The generator writes a `dataset` folder, which stands in for the downloaded files.
  expect(await exit(python('synthetic', folder, '--parcels', '300')())).toBe(0)
  await rename(join(folder, 'dataset'), join(folder, 'files'))

  const worker = python('work')({
    DATABASE_URL: database.url('worker'),
    VOLUME_PATH: volume,
  })
  let output = ''
  worker.stdout.on('data', (chunk: Buffer) => (output += chunk.toString()))
  const stopped = exit(worker)
  try {
    const userId = await addUser(database.db)
    const span = newSpan(undefined)
    const id = await withTrace(span, () =>
      addJob(services, { kind: 'import_dataset', datasetId, userId }),
    )
    await expect
      .poll(async () => isFinished((await getJob(services, id))!.state), { timeout: 60_000 })
      .toBe(true)
    expect(await getJob(services, id)).toMatchObject({ state: 'succeeded', error: null })
    const [dataset] = await database.db
      .select()
      .from(tables.datasets)
      .where(eq(tables.datasets.id, datasetId))
    expect(dataset).toMatchObject({ status: 'ready' })

    worker.kill('SIGTERM')
    expect(await stopped).toBe(0)
    const finished = output
      .trim()
      .split('\n')
      .map(parseLine)
      .find((record) => record.eventName === 'model_runner.job.finished')
    expect(finished!.traceId).toBe(span.traceId)
  } finally {
    worker.kill('SIGKILL')
    await database.close()
    await rm(volume, { recursive: true })
  }
})
