/**
 * Which request or job each log record belongs to, as a W3C trace. No spans are
 * recorded: they only supply the IDs.
 */
import { AsyncLocalStorage } from 'node:async_hooks'
import { randomBytes } from 'node:crypto'
import { TraceFlags, type SpanContext } from '@opentelemetry/api'
import { parseTraceParent } from '@opentelemetry/core'

const storage = new AsyncLocalStorage<SpanContext>()

export const currentTrace = (): SpanContext | undefined => storage.getStore()

/** Continues the caller's trace from a valid `traceparent`, or starts one. */
export function newSpan(traceparent: string | undefined): SpanContext {
  const parent = traceparent ? parseTraceParent(traceparent) : null
  return {
    traceId: parent?.traceId ?? randomBytes(16).toString('hex'),
    spanId: randomBytes(8).toString('hex'),
    traceFlags: parent?.traceFlags ?? TraceFlags.NONE,
  }
}

export const withTrace = <T>(span: SpanContext, run: () => T): T => storage.run(span, run)

/** For passing the trace on: to civil-os, or with a job. */
export function traceparentOf(span: SpanContext): string {
  return `00-${span.traceId}-${span.spanId}-${span.traceFlags.toString(16).padStart(2, '0')}`
}
