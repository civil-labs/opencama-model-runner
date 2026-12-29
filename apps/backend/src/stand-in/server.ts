/**
 * A stand-in for civil-os, for the demo and tests. It answers the calls Model
 * Runner makes, from a folder with one synthetic dataset. Tests can make it fail in
 * the ways civil-os can.
 */
import { createHash, createHmac, randomBytes, randomUUID, timingSafeEqual } from 'node:crypto'
import { createReadStream, existsSync } from 'node:fs'
import { readdir, readFile, stat } from 'node:fs/promises'
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http'
import { join } from 'node:path'
import { create } from '@bufbuild/protobuf'
import { anyPack, timestampDate, timestampFromDate, type Timestamp } from '@bufbuild/protobuf/wkt'
import {
  ChecksumAlgorithm,
  InstanceService,
  ModelingDatasetFileName,
  ModelingDatasetSchema,
  ModelingDatasetsService,
  OperationSchema,
  OperationsService,
  State,
  ValuationsService,
  type ModelingDataset,
  type Operation,
} from '@civil-labs/civil-os-api'
import { Code, ConnectError, type HandlerContext, type ServiceImpl } from '@connectrpc/connect'
import { connectNodeAdapter } from '@connectrpc/connect-node'
import { createRemoteJWKSet, jwtVerify } from 'jose'

export interface StandInOptions {
  /** A synthetic dataset: a manifest.json and its Parquet files. */
  folder: string
  issuer: string
  audience?: string
  /** Where clients reach this server, for its download URLs. */
  publicUrl: string
  /** How long a new dataset takes. */
  operationMs?: number
}

/** Ways to fail, for tests. Each stays until it's changed. */
export interface Faults {
  /** How many times to give out URLs that have expired. */
  expiredUrls: number
  wrongChecksum: boolean
  /** Sends fewer bytes than promised. */
  truncated: boolean
  /** No job-runner: datasets can't be made. */
  noJobRunner: boolean
  /** Nothing works. */
  unavailable: boolean
  operationFails: boolean
}

const MANIFEST = 'manifest'
const NEEDS_VALUATION = new Set(['parcel_values', 'improvement_values'])

type Manifest = Record<string, unknown> & { files: { name: string }[] }

export interface StandIn {
  server: Server
  faults: Faults
  /** What each call carried, for tests. */
  calls: { method: string; authorization: string | null; traceparent: string | null }[]
  /** The one that's there from the start. */
  datasetId: string
}

export async function createStandIn(options: StandInOptions): Promise<StandIn> {
  const { folder, issuer, audience = 'civil-os', operationMs = 3000 } = options
  const faults: Faults = {
    expiredUrls: 0,
    wrongChecksum: false,
    truncated: false,
    noJobRunner: false,
    unavailable: false,
    operationFails: false,
  }
  const calls: StandIn['calls'] = []
  const manifest = JSON.parse(await readFile(join(folder, 'manifest.json'), 'utf8')) as Manifest
  const datasets = new Map<string, { dataset: ModelingDataset; manifest: Buffer }>()
  const operations = new Map<string, { startedAt: number; datasetId: string; failed: boolean }>()
  const first = await addDataset(
    String(manifest.dataset_id),
    new Date(String(manifest.legal_as_of)),
    new Date(String(manifest.sales_since)),
    'valuation' in manifest && manifest.valuation
      ? String((manifest.valuation as { id: string }).id)
      : undefined,
  )

  async function addDataset(
    id: string,
    legalAsOf: Date,
    salesSince: Date,
    valuationId: string | undefined,
  ): Promise<string> {
    const names = (await readdir(folder))
      .filter((name) => name.endsWith('.parquet'))
      .map((name) => name.slice(0, -'.parquet'.length))
      .filter((name) => valuationId !== undefined || !NEEDS_VALUATION.has(name))
    const own = Buffer.from(
      JSON.stringify({
        ...manifest,
        dataset_id: id,
        legal_as_of: legalAsOf.toISOString(),
        sales_since: salesSince.toISOString(),
        files: manifest.files.filter(({ name }) => names.includes(name)),
      }),
    )
    const files = await Promise.all(
      names.map(async (name) => {
        const path = join(folder, `${name}.parquet`)
        return { name, size: (await stat(path)).size, sha256: sha256(await readFile(path)) }
      }),
    )
    files.push({ name: MANIFEST, size: own.length, sha256: sha256(own) })
    const dataset = create(ModelingDatasetSchema, {
      id,
      legalAsOf: timestampFromDate(legalAsOf),
      salesSince: timestampFromDate(salesSince),
      ...(valuationId !== undefined && { valuationId }),
      readAt: timestampFromDate(new Date()),
      createTime: timestampFromDate(new Date()),
      schemaVersion: String(manifest.schema_version),
      files: files.map(({ name, size, sha256 }) => ({
        name: fileName(name),
        sizeBytes: BigInt(size),
        checksum: { algorithm: ChecksumAlgorithm.SHA256, value: sha256 },
      })),
    })
    datasets.set(id, { dataset, manifest: own })
    return id
  }

  // Tokens

  // The issuer is found on first use, since both may be starting at once.
  let keys: ReturnType<typeof createRemoteJWKSet> | undefined
  async function check(context: HandlerContext): Promise<void> {
    const authorization = context.requestHeader.get('authorization')
    calls.push({
      method: context.method.name,
      authorization,
      traceparent: context.requestHeader.get('traceparent'),
    })
    if (faults.unavailable) throw new ConnectError('the database is away', Code.Unavailable)
    if (!keys) {
      const response = await fetch(`${issuer}/.well-known/openid-configuration`)
      const { jwks_uri } = (await response.json()) as { jwks_uri: string }
      keys = createRemoteJWKSet(new URL(jwks_uri))
    }
    try {
      await jwtVerify(authorization?.replace(/^Bearer /, '') ?? '', keys, { issuer, audience })
    } catch {
      throw new ConnectError('invalid token', Code.Unauthenticated)
    }
  }

  // Download URLs, signed as object storage signs them

  const secret = randomBytes(32)
  const sign = (path: string, expires: number) =>
    createHmac('sha256', secret).update(`${path}?${expires}`).digest('hex')

  function download(id: string, name: string) {
    let expiresAt = Date.now() + 15 * 60_000
    if (faults.expiredUrls > 0) expiresAt = Date.now() - 1000
    const path = `/files/${id}/${name}`
    return {
      url: `${options.publicUrl}${path}?expires=${expiresAt}&signature=${sign(path, expiresAt)}`,
      expiresAt: timestampFromDate(new Date(Date.now() + 15 * 60_000)),
    }
  }

  async function sendFile(request: IncomingMessage, response: ServerResponse): Promise<void> {
    const url = new URL(request.url!, options.publicUrl)
    const [, , id = '', name = ''] = url.pathname.split('/')
    const expires = Number(url.searchParams.get('expires'))
    const given = Buffer.from(url.searchParams.get('signature') ?? '')
    const expected = Buffer.from(sign(url.pathname, expires))
    const found = datasets.get(id)
    const signed = given.length === expected.length && timingSafeEqual(given, expected)
    if (!signed || !found || expires < Date.now()) {
      response.writeHead(403).end('Request has expired')
      return
    }
    if (name === MANIFEST) {
      response.end(found.manifest)
      return
    }
    const path = join(folder, `${name}.parquet`)
    if (!existsSync(path)) {
      response.writeHead(404).end()
      return
    }
    const { size } = await stat(path)
    const end = faults.truncated ? Math.max(0, size - 2) : size - 1
    createReadStream(path, { end }).pipe(response)
  }

  // Services

  const get = (id: string): ModelingDataset => {
    const found = datasets.get(id)
    if (!found) throw new ConnectError('no such dataset', Code.NotFound)
    return found.dataset
  }

  const modeling: ServiceImpl<typeof ModelingDatasetsService> = {
    async createModelingDataset(request, context) {
      await check(context)
      if (faults.noJobRunner) throw new ConnectError('no job-runner', Code.Unavailable)
      if (!request.salesSince) {
        throw new ConnectError('sales_since is required', Code.InvalidArgument)
      }
      const datasetId = randomUUID()
      const date = (t: Timestamp | undefined) => (t ? timestampDate(t) : new Date())
      await addDataset(
        datasetId,
        date(request.legalAsOf),
        date(request.salesSince),
        request.valuationId,
      )
      const id = randomUUID()
      operations.set(id, { startedAt: Date.now(), datasetId, failed: faults.operationFails })
      return { operation: operation(id) }
    },
    async getModelingDataset({ id }, context) {
      await check(context)
      return { dataset: get(id) }
    },
    async listModelingDatasets({ first: size = 50, after }, context) {
      await check(context)
      const unfinished = new Set(
        [...operations.keys()]
          .map(operation)
          .filter((o) => o.state !== State.SUCCEEDED)
          .map((o) => operations.get(o.id)!.datasetId),
      )
      const all = [...datasets.values()]
        .map(({ dataset }) => dataset)
        .filter(({ id }) => !unfinished.has(id))
        .reverse()
      const start = after ? all.findIndex(({ id }) => id === after) + 1 : 0
      const page = all.slice(start, start + size)
      const more = start + size < all.length
      return {
        datasets: page,
        pageInfo: { hasNextPage: more, ...(more && { endCursor: page.at(-1)!.id }) },
      }
    },
    async getModelingDatasetDownloadUrls({ id, names }, context) {
      await check(context)
      const files = get(id).files.filter(({ name }) => names.length === 0 || names.includes(name))
      const downloads = files.map(({ name, checksum }) => {
        const { url, expiresAt } = download(id, nameOf(name))
        const value = faults.wrongChecksum ? '0'.repeat(64) : checksum!.value
        return {
          name,
          target: {
            request: { url, method: 'GET', requiredHeaders: {} },
            expiresAt,
            checksum: { algorithm: ChecksumAlgorithm.SHA256, value },
          },
        }
      })
      if (faults.expiredUrls > 0) faults.expiredUrls -= 1
      return { downloads }
    },
  }

  function operation(id: string): Operation {
    const found = operations.get(id)
    if (!found) throw new ConnectError('no such operation', Code.NotFound)
    const age = Date.now() - found.startedAt
    const done = age >= operationMs
    const state = done
      ? found.failed
        ? State.FAILED
        : State.SUCCEEDED
      : age < operationMs / 4
        ? State.QUEUED
        : State.RUNNING
    return create(OperationSchema, {
      id,
      kind: 'modeling.dataset',
      state,
      done,
      createTime: timestampFromDate(new Date(found.startedAt)),
      attempt: 1,
      ...(state === State.RUNNING && {
        progress: { done: BigInt(Math.floor((22 * age) / operationMs)), total: 22n },
      }),
      ...(state === State.SUCCEEDED && {
        result: {
          case: 'response' as const,
          value: anyPack(ModelingDatasetSchema, get(found.datasetId)),
        },
      }),
      ...(state === State.FAILED && {
        result: { case: 'error' as const, value: { code: 13, message: 'the export failed' } },
      }),
    })
  }

  const handleRpc = connectNodeAdapter({
    routes(router) {
      router.service(InstanceService, {
        getInstanceMetadata: () => {
          if (faults.unavailable) throw new ConnectError('starting', Code.Unavailable)
          return { authIssuerUrl: issuer }
        },
      })
      router.service(ModelingDatasetsService, modeling)
      router.service(ValuationsService, {
        async getValuations(_, context) {
          await check(context)
          const { valuationId: id } = get(first)
          return id
            ? { valuations: { [id]: { id, valuationTimestamp: get(first).legalAsOf! } } }
            : {}
        },
      })
      router.service(OperationsService, {
        async getOperation({ id }, context) {
          await check(context)
          return { operation: operation(id) }
        },
      })
    },
  })

  const server = createServer((request, response) => {
    if (request.url === '/healthz') response.end('ok')
    else if (request.url?.startsWith('/files/')) void sendFile(request, response)
    else handleRpc(request, response)
  })
  return { server, faults, calls, datasetId: first }
}

const sha256 = (data: Buffer) => createHash('sha256').update(data).digest('hex')

/** `parcel_values` and the like: the file's name without its extension. */
const nameOf = (name: ModelingDatasetFileName) => ModelingDatasetFileName[name].toLowerCase()

const fileName = (name: string): ModelingDatasetFileName =>
  ModelingDatasetFileName[name.toUpperCase() as keyof typeof ModelingDatasetFileName]
