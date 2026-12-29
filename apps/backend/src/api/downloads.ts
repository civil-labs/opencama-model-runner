import { Hono } from 'hono'
import { z } from 'zod'
import type { AppEnv, Services } from '../app.ts'
import { finishedRun } from '../jobs/index.ts'

const TYPES = { csv: 'text/csv; charset=utf-8', parquet: 'application/vnd.apache.parquet' } as const

/** A finished run's values as a file, for everyone signed in: /api/runs/<run>/values.csv or .parquet. */
export function downloadRoutes({ db, properties }: Pick<Services, 'db' | 'properties'>) {
  return new Hono<AppEnv>().get('/:run/:file{values\\.(?:csv|parquet)}', async (c) => {
    if (!c.get('session')) return c.json({ error: 'Sign in first.' }, 401)
    const id = z.uuid().safeParse(c.req.param('run'))
    const run = id.success ? await finishedRun(db, id.data) : undefined
    if (!run) return c.json({ error: 'Not found' }, 404)
    const format = c.req.param('file').endsWith('csv') ? 'csv' : 'parquet'
    const body =
      format === 'csv'
        ? await properties.runCsv(run.datasetFolder, run.folder)
        : new Uint8Array(await properties.runParquet(run.folder))
    return c.body(body, 200, {
      'Content-Type': TYPES[format],
      'Content-Disposition': `attachment; filename="values-${run.id.slice(0, 8)}.${format}"`,
      'Cache-Control': 'private, no-store',
    })
  })
}
