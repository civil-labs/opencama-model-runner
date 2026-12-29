import { eq } from 'drizzle-orm'
import { Hono } from 'hono'
import { z } from 'zod'
import type { AppEnv, Services } from '../app.ts'
import { tables } from '../db/index.ts'
import { parseTile } from '../properties/tiles.ts'

const DAY_SECONDS = 24 * 60 * 60

/** Map tiles of a dataset's parcels, for everyone signed in: /api/tiles/<dataset>/<z>/<x>/<y>. */
export function tileRoutes({ db, properties }: Pick<Services, 'db' | 'properties'>) {
  return new Hono<AppEnv>().get('/:dataset/:z/:x/:y', async (c) => {
    if (!c.get('session')) return c.json({ error: 'Sign in first.' }, 401)
    const { dataset, z: zoom, x, y } = c.req.param()
    const tile = parseTile(zoom, x, y)
    const id = z.uuid().safeParse(dataset)
    const [found] =
      tile && id.success
        ? await db.select().from(tables.datasets).where(eq(tables.datasets.id, id.data))
        : []
    if (!tile || found?.status !== 'ready') return c.json({ error: 'Not found' }, 404)
    const bytes = await properties.tile(found.folder, tile)
    // An imported dataset never changes. A day leaves room for a release that draws it differently.
    return c.body(new Uint8Array(bytes), 200, {
      'Content-Type': 'application/vnd.mapbox-vector-tile',
      'Cache-Control': `private, max-age=${DAY_SECONDS}`,
    })
  })
}
