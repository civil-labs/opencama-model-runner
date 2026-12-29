/**
 * OpenTelemetry logs. A message is short and fixed, and whatever varies is an
 * attribute.
 *
 * `LogAttributes` is the whole list of what a record may hold. Tokens, cookies,
 * session IDs, query strings, bodies, names and property data aren't in it, so
 * logging one doesn't compile.
 */
import { randomUUID } from 'node:crypto'
import { ROOT_CONTEXT, trace } from '@opentelemetry/api'
import { SeverityNumber } from '@opentelemetry/api-logs'
import { OTLPLogExporter } from '@opentelemetry/exporter-logs-otlp-proto'
import { JsonLogsSerializer } from '@opentelemetry/otlp-transformer'
import { resourceFromAttributes } from '@opentelemetry/resources'
import {
  BatchLogRecordProcessor,
  LoggerProvider,
  SimpleLogRecordProcessor,
  type LogRecordExporter,
  type LogRecordProcessor,
  type ReadableLogRecord,
} from '@opentelemetry/sdk-logs'
import type { LoggingConfig } from '../config.ts'
import { currentTrace } from './trace.ts'

export interface LogAttributes {
  'http.request.method'?: string
  'http.route'?: string
  'url.path'?: string
  'http.response.status_code'?: number
  /** Model Runner's own ID, never the subject, name or email. */
  'user.id'?: string
  'rpc.method'?: string
  'rpc.response.status_code'?: string
  'exception.type'?: string
  'exception.message'?: string
  'exception.stacktrace'?: string
  'server.port'?: number
  'model_runner.duration_ms'?: number
  'model_runner.reason'?: string
  /** Names only. A value can be a secret. */
  'model_runner.settings'?: string[]
  'model_runner.job.id'?: string
  'model_runner.job.kind'?: string
  'model_runner.project.id'?: string
  'model_runner.run.id'?: string
  'model_runner.dataset.id'?: string
}

const levels = {
  debug: SeverityNumber.DEBUG,
  info: SeverityNumber.INFO,
  warn: SeverityNumber.WARN,
  error: SeverityNumber.ERROR,
  fatal: SeverityNumber.FATAL,
}
export type Level = keyof typeof levels

export interface Logger {
  /** `event` names a kind of record that something might look for. */
  log: (level: Level, message: string, attributes?: LogAttributes, event?: string) => void
  /** Sends what's waiting. */
  close: () => Promise<void>
}

type Write = (line: string) => void
// Straight to the file or pipe, so a crash doesn't lose the last lines.
const toStdout: Write = (line) => void process.stdout.write(line)

export function createLogger(config: LoggingConfig, write: Write = toStdout): Logger {
  const processors = processorsFor(config, write)
  const provider = new LoggerProvider({
    resource: resourceFromAttributes({
      'service.name': 'model-runner-backend',
      'service.version': config.MODEL_RUNNER_VERSION,
      'service.instance.id': randomUUID(),
    }),
    processors,
  })
  const logger = provider.getLogger('model-runner')
  const lowest = levels[config.LOG_LEVEL]
  return {
    log(level, message, attributes = {}, event) {
      if (levels[level] < lowest) return
      const span = currentTrace()
      logger.emit({
        severityNumber: levels[level],
        severityText: level.toUpperCase(),
        body: message,
        attributes: { ...attributes },
        ...(event && { eventName: event }),
        ...(span && { context: trace.setSpanContext(ROOT_CONTEXT, span) }),
      })
    },
    close: () => provider.shutdown(),
  }
}

function processorsFor(config: LoggingConfig, write: Write): LogRecordProcessor[] {
  if (config.OTEL_LOGS_EXPORTER === 'none') return []
  if (config.OTEL_LOGS_EXPORTER === 'otlp') {
    return [new BatchLogRecordProcessor({ exporter: new OTLPLogExporter() })]
  }
  const format = config.LOG_FORMAT === 'pretty' ? pretty : otlpJson
  return [new SimpleLogRecordProcessor({ exporter: lineExporter(format, write) })]
}

function lineExporter(
  format: (record: ReadableLogRecord) => string,
  write: Write,
): LogRecordExporter {
  return {
    export(records, done) {
      for (const record of records) write(format(record) + '\n')
      done({ code: 0 })
    },
    forceFlush: () => Promise.resolve(),
    shutdown: () => Promise.resolve(),
  }
}

/** OTLP's JSON file format: each line is a whole export request. */
function otlpJson(record: ReadableLogRecord): string {
  return new TextDecoder().decode(JsonLogsSerializer.serializeRequest([record]))
}

/** For reading in a terminal. */
function pretty(record: ReadableLogRecord): string {
  const { 'exception.stacktrace': stack, ...rest } = record.attributes
  const time = new Date(record.hrTime[0] * 1000).toISOString().slice(11, 19)
  const details = Object.entries(rest).map(([key, value]) => `${key}=${JSON.stringify(value)}`)
  const line = [time, record.severityText?.padEnd(5), record.body, ...details].join(' ')
  return typeof stack === 'string' ? `${line}\n${stack}` : line
}

/** An error of our own code. An error from openavmkit can quote property data. */
export function exceptionAttributes(error: unknown): LogAttributes {
  if (!(error instanceof Error)) return { 'exception.type': typeof error }
  return {
    'exception.type': error.name,
    'exception.message': error.message,
    ...(error.stack && { 'exception.stacktrace': error.stack }),
  }
}
