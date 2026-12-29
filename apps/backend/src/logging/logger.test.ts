import { createServer } from 'node:http'
import type { AddressInfo } from 'node:net'
import { afterEach, expect, it, vi } from 'vitest'
import { parseLine } from '../test/app.ts'
import { createLogger, type LogAttributes } from './logger.ts'

const config = {
  LOG_LEVEL: 'info',
  LOG_FORMAT: 'otlp',
  OTEL_LOGS_EXPORTER: 'otlp/stdout',
  MODEL_RUNNER_VERSION: '1.2.3',
} as const

afterEach(() => vi.unstubAllEnvs())

it('writes one line of OTLP JSON for each record, at once', () => {
  const lines: string[] = []
  const logger = createLogger(config, (line) => lines.push(line))
  logger.log('warn', 'First', { 'user.id': 'u' }, 'model_runner.first')
  logger.log('info', 'Second\nline')
  expect(lines).toHaveLength(2)
  for (const line of lines) expect(line.indexOf('\n')).toBe(line.length - 1)
  expect(parseLine(lines[0]!)).toMatchObject({
    severityText: 'WARN',
    severityNumber: 13,
    body: 'First',
    eventName: 'model_runner.first',
    attributes: { 'user.id': 'u' },
  })
  const { resourceLogs } = JSON.parse(lines[0]!) as {
    resourceLogs: { resource: { attributes: unknown[] } }[]
  }
  expect(resourceLogs[0]!.resource.attributes).toContainEqual({
    key: 'service.version',
    value: { stringValue: '1.2.3' },
  })
})

it('leaves out records below its level', () => {
  const lines: string[] = []
  const logger = createLogger({ ...config, LOG_LEVEL: 'warn' }, (line) => lines.push(line))
  logger.log('info', 'Quiet')
  logger.log('error', 'Loud')
  expect(lines.map((line) => parseLine(line).body)).toEqual(['Loud'])
})

it('writes readable lines for development', () => {
  const lines: string[] = []
  const logger = createLogger({ ...config, LOG_FORMAT: 'pretty' }, (line) => lines.push(line))
  logger.log('info', 'Started', { 'server.port': 4320 })
  expect(lines[0]).toMatch(/^\d\d:\d\d:\d\d INFO {2}Started server\.port=4320\n$/)
})

it("sends records to a collector when OpenTelemetry's settings say so", async () => {
  const received: { path: string | undefined; bytes: number }[] = []
  const collector = createServer((request, response) => {
    let bytes = 0
    request.on('data', (chunk: Buffer) => (bytes += chunk.length))
    request.on('end', () => {
      received.push({ path: request.url, bytes })
      response.end()
    })
  })
  await new Promise<void>((ready) => collector.listen(0, '127.0.0.1', ready))
  const { port } = collector.address() as AddressInfo
  vi.stubEnv('OTEL_EXPORTER_OTLP_ENDPOINT', `http://127.0.0.1:${port}`)
  const lines: string[] = []
  const logger = createLogger({ ...config, OTEL_LOGS_EXPORTER: 'otlp' }, (line) => lines.push(line))
  logger.log('info', 'Sent')
  await logger.close()
  collector.close()
  expect(received).toHaveLength(1)
  expect(received[0]!.path).toBe('/v1/logs')
  expect(received[0]!.bytes).toBeGreaterThan(0)
  expect(lines).toEqual([])
})

it("doesn't compile with an attribute that isn't on the list", () => {
  // @ts-expect-error Tokens are never logged.
  const attributes: LogAttributes = { access_token: 'x' }
  expect(attributes).toBeDefined()
})
