import { ModelingDatasetsService, OperationsService } from '@civil-labs/civil-os-api'
import { Code, createClient } from '@connectrpc/connect'
import { createConnectTransport } from '@connectrpc/connect-node'
import { afterAll, beforeAll, expect, it } from 'vitest'
import { signInDirectly, testStandIn, type TestStandIn } from '../test/stand-in.ts'

let standIn: TestStandIn
beforeAll(async () => {
  standIn = await testStandIn()
})
afterAll(() => standIn.close())

function client<T extends typeof ModelingDatasetsService | typeof OperationsService>(
  service: T,
  token: string,
) {
  const transport = createConnectTransport({
    baseUrl: standIn.url,
    httpVersion: '1.1',
    interceptors: [
      (next) => (request) => {
        request.header.set('authorization', `Bearer ${token}`)
        return next(request)
      },
    ],
  })
  return createClient(service, transport)
}

it("refuses a token that isn't one, and one that isn't for civil-os", async () => {
  const unauthenticated = { code: Code.Unauthenticated }
  const list = (token: string) =>
    client(ModelingDatasetsService, token).listModelingDatasets({})
  await expect(list('nonsense')).rejects.toMatchObject(unauthenticated)
  const other = await signInDirectly('alex', 'openid')
  await expect(list(other.access_token)).rejects.toMatchObject(unauthenticated)
})

it('makes a dataset, and lists it once it is finished', async () => {
  const { access_token } = await signInDirectly()
  const datasets = client(ModelingDatasetsService, access_token)
  const operations = client(OperationsService, access_token)
  const salesSince = { seconds: 1_600_000_000n, nanos: 0 }
  const { operation } = await datasets.createModelingDataset({ salesSince })
  expect(operation!.done).toBe(false)
  expect((await datasets.listModelingDatasets({})).datasets).toHaveLength(1)
  await expect
    .poll(async () => (await operations.getOperation({ id: operation!.id })).operation!.done)
    .toBe(true)
  const listed = await datasets.listModelingDatasets({})
  expect(listed.datasets).toHaveLength(2)
  // Without a valuation, there are no value files: the manifest and two others.
  expect(listed.datasets[0]!.files).toHaveLength(3)
})
