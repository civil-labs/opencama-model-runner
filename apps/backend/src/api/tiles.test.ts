import { basename, dirname } from 'node:path'
import { VectorTile } from '@mapbox/vector-tile'
import { eq } from 'drizzle-orm'
import { PbfReader } from 'pbf'
import { afterAll, beforeAll, describe, expect, inject, it } from 'vitest'
import { tables } from '../db/index.ts'
import type { Imported } from '../properties/index.ts'
import { testApp } from '../test/app.ts'
import { APP_URL, Browser } from '../test/browser.ts'
import { testDatabase, type TestDatabase } from '../test/database.ts'
import { addDataset, exampleSummary } from '../test/rows.ts'
import { DEMO_CLIENT, DEMO_SCOPE, testStandIn, type TestStandIn } from '../test/stand-in.ts'

const county = inject('county')
const dataset: Imported = { folder: basename(county), summary: exampleSummary }
let database: TestDatabase
let standIn: TestStandIn
let app: ReturnType<typeof testApp>
let browser: Browser
let id: string

beforeAll(async () => {
  ;[database, standIn] = await Promise.all([testDatabase(), testStandIn()])
  id = await addDataset(database.db)
  const { folder } = dataset
  await database.db.update(tables.datasets).set({ folder }).where(eq(tables.datasets.id, id))
  app = testApp(database, {
    APP_URL,
    VOLUME_PATH: dirname(county),
    CIVIL_OS_URL: standIn.url,
    OIDC_CLIENT_ID: DEMO_CLIENT.id,
    OIDC_CLIENT_SECRET: DEMO_CLIENT.secret,
    OIDC_SCOPE: DEMO_SCOPE,
  })
  browser = new Browser(app.app)
  await browser.signIn()
})
afterAll(() => Promise.all([database.close(), standIn.close()]))

/** The parcels in a tile, and what each is drawn as. */
async function parcels(path: string) {
  const response = await browser.request(`/api/tiles/${id}/${path}`)
  expect(response.status).toBe(200)
  const { layers } = new VectorTile(new PbfReader(new Uint8Array(await response.arrayBuffer())))
  const layer = layers.parcels
  const features = Array.from({ length: layer?.length ?? 0 }, (_, i) => layer!.feature(i))
  return new Map(features.map((f) => [String(f.properties.id), f.type]))
}
const POINT = 1
const POLYGON = 3

/** The tile over a place in the county, at a zoom. */
async function over(z: number) {
  const [west, south, east, north] = (await app.services.properties.bounds(dataset))!
  const angle = (((south + north) / 2) * Math.PI) / 180
  const across = 2 ** z
  const x = Math.floor((((west + east) / 2 + 180) / 360) * across)
  const y = Math.floor(((1 - Math.asinh(Math.tan(angle)) / Math.PI) / 2) * across)
  return `${z}/${x}/${y}`
}

describe('tiles', () => {
  it('have every parcel with a shape as a point, from far away', async () => {
    const found = await parcels('0/0/0')
    const ids = await app.services.properties.parcelIds(dataset)
    expect(new Set(found.values())).toEqual(new Set([POINT]))
    expect(ids).toEqual(expect.arrayContaining([...found.keys()]))
    expect(found.size).toBeGreaterThan(ids.length * 0.9)
    expect(found.size).toBeLessThan(ids.length)
  })

  it('have outlines up close, of the parcels that are there', async () => {
    const far = await parcels(await over(13))
    expect(new Set(far.values())).toEqual(new Set([POINT]))
    const near = await parcels(await over(16))
    expect([...near.values()]).toContain(POLYGON)
    expect(near.size).toBeGreaterThan(0)
    expect(near.size).toBeLessThan(far.size)
  })

  it('are empty where there is nothing', async () => {
    expect((await parcels('16/0/0')).size).toBe(0)
  })

  it('are kept by the browser, and not by anything it shares', async () => {
    const response = await browser.request(`/api/tiles/${id}/0/0/0`)
    expect(response.headers.get('cache-control')).toBe('private, max-age=86400')
    expect(response.headers.get('content-type')).toBe('application/vnd.mapbox-vector-tile')
  })

  it('need a session', async () => {
    const response = await new Browser(app.app).request(`/api/tiles/${id}/0/0/0`)
    expect(response.status).toBe(401)
  })

  it("don't exist outside the map, or for a dataset that isn't ready", async () => {
    const waiting = await addDataset(database.db, 'downloading')
    const none = [`${id}/17/0/0`, `${id}/1/2/0`, `${id}/0/0/-1`, `${id}/a/0/0`, 'x/0/0/0']
    for (const path of [...none, `${waiting}/0/0/0`]) {
      expect((await browser.request(`/api/tiles/${path}`)).status, path).toBe(404)
    }
  })
})
