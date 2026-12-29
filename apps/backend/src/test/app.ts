import { readConfig } from '../config.ts'
import { createApp } from '../app.ts'
import { createLogger } from '../logging/logger.ts'
import { Properties } from '../properties/index.ts'
import type { TestDatabase } from './database.ts'

export const testEnvironment = {
  APP_URL: 'https://model-runner.example.com',
  DATABASE_URL: 'postgres://localhost/none',
  VOLUME_PATH: '/tmp',
  SESSION_KEY: Buffer.alloc(32, 1).toString('base64'),
  CIVIL_OS_URL: 'https://civil-os.example.com',
  OIDC_CLIENT_ID: 'model-runner',
  OIDC_CLIENT_SECRET: 'client-secret',
  BASEMAP_STYLE_URL: 'https://tiles.example.com/style.json',
}

/** One log record, from a line of OTLP JSON. */
export interface LoggedRecord {
  severityText: string
  body: string
  eventName?: string
  traceId?: string
  spanId?: string
  attributes: Record<string, unknown>
}

interface OtlpValue {
  stringValue?: string
  intValue?: number | string
  doubleValue?: number
}
interface OtlpLine {
  resourceLogs: {
    scopeLogs: {
      logRecords: (Omit<LoggedRecord, 'body' | 'attributes'> & {
        body: OtlpValue
        // Python leaves out an empty list.
        attributes?: { key: string; value: OtlpValue }[]
      })[]
    }[]
  }[]
}

export function parseLine(line: string): LoggedRecord {
  const records = (JSON.parse(line) as OtlpLine).resourceLogs.flatMap((resource) =>
    resource.scopeLogs.flatMap((scope) => scope.logRecords),
  )
  if (records.length !== 1) throw new Error(`${records.length} records in one line`)
  const record = records[0]!
  const plain = (value: OtlpValue) => Object.values(value)[0] as unknown
  return {
    ...record,
    body: String(plain(record.body)),
    attributes: Object.fromEntries((record.attributes ?? []).map(({ key, value }) => [key, plain(value)])),
  }
}

export function testApp(
  database: TestDatabase,
  environment: Record<string, string> = {},
  frontend?: string,
) {
  const lines: string[] = []
  const config = readConfig({ ...testEnvironment, ...environment })
  const logger = createLogger(config, (line) => lines.push(line))
  const imported: string[] = []
  const importDataset = (id: string) => Promise.resolve(void imported.push(id))
  const properties = new Properties({ volume: config.VOLUME_PATH })
  const services = { config, db: database.db, logger, properties, importDataset }
  const app = createApp(services, frontend)
  return { app, services, imported, lines, records: () => lines.map(parseLine) }
}
