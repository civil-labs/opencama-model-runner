import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import type { AddressInfo } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { inject } from 'vitest'
import { createStandIn, type StandIn } from '../stand-in/server.ts'

export interface TestStandIn extends StandIn {
  url: string
  close: () => Promise<void>
}

/** A stand-in for civil-os, with small files that aren't really Parquet. */
export async function testStandIn(operationMs = 200): Promise<TestStandIn> {
  const folder = await mkdtemp(join(tmpdir(), 'stand-in-'))
  const names = ['parcels', 'sales', 'parcel_values', 'improvement_values']
  for (const name of names) await writeFile(join(folder, `${name}.parquet`), name.repeat(5000))
  await writeFile(
    join(folder, 'manifest.json'),
    JSON.stringify({
      schema_version: '1.0',
      dataset_id: '6d1f5c1e-0000-4000-8000-000000000001',
      legal_as_of: '2026-01-01T00:00:00Z',
      sales_since: '2021-01-01T00:00:00Z',
      valuation: { id: '6d1f5c1e-0000-4000-8000-000000000002' },
      files: names.map((name) => ({ name })),
    }),
  )
  // Its own address goes in its download URLs, so it listens before it's made.
  let port = 0
  const standIn = await createStandIn({
    folder,
    issuer: inject('issuer'),
    get publicUrl() {
      return `http://127.0.0.1:${port}`
    },
    operationMs,
  })
  await new Promise<void>((ready) => standIn.server.listen(0, '127.0.0.1', ready))
  port = (standIn.server.address() as AddressInfo).port
  return {
    ...standIn,
    url: `http://127.0.0.1:${port}`,
    close: async () => {
      standIn.server.closeAllConnections()
      await new Promise((done) => standIn.server.close(done))
      await rm(folder, { recursive: true })
    },
  }
}

export const DEMO_CLIENT = { id: 'model-runner', secret: 'model-runner-demo-secret' }
export const DEMO_SCOPE =
  'openid profile email offline_access audience:server:client_id:civil-os'

/** A demo user's tokens, without the sign-in pages. */
export async function signInDirectly(user = 'alex', scope = DEMO_SCOPE) {
  const response = await fetch(`${inject('issuer')}/token`, {
    method: 'POST',
    headers: {
      authorization: `Basic ${btoa(`${DEMO_CLIENT.id}:${DEMO_CLIENT.secret}`)}`,
    },
    body: new URLSearchParams({
      grant_type: 'password',
      username: `${user}@example.com`,
      password: 'demo-password',
      scope,
    }),
  })
  if (!response.ok) throw new Error(`Dex: ${await response.text()}`)
  return (await response.json()) as { access_token: string; refresh_token: string }
}
