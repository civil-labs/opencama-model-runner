/** Calls to civil-os, with the user's own token, so civil-os applies its own policy. */
import {
  InstanceService,
  ModelingDatasetsService,
  OperationsService,
  ValuationsService,
} from '@civil-labs/civil-os-api'
import { Code, ConnectError, createClient, type Interceptor } from '@connectrpc/connect'
import { createConnectTransport } from '@connectrpc/connect-node'
import type { Logger } from '../logging/logger.ts'
import { currentTrace, traceparentOf } from '../logging/trace.ts'

const TIMEOUT_MS = 30_000

interface Options {
  url: string
  logger: Logger
  /** Asked for on each call, since it can be refreshed in between. */
  accessToken?: () => Promise<string>
}

export function civilOs({ url, logger, accessToken }: Options) {
  const transport = createConnectTransport({
    baseUrl: url,
    httpVersion: '1.1',
    defaultTimeoutMs: TIMEOUT_MS,
    interceptors: [logFailures(logger), addHeaders(accessToken)],
  })
  return {
    instance: createClient(InstanceService, transport),
    datasets: createClient(ModelingDatasetsService, transport),
    operations: createClient(OperationsService, transport),
    valuations: createClient(ValuationsService, transport),
  }
}
export type CivilOs = ReturnType<typeof civilOs>

function addHeaders(accessToken: Options['accessToken']): Interceptor {
  return (next) => async (request) => {
    if (accessToken) request.header.set('authorization', `Bearer ${await accessToken()}`)
    const span = currentTrace()
    if (span) request.header.set('traceparent', traceparentOf(span))
    return next(request)
  }
}

function logFailures(logger: Logger): Interceptor {
  return (next) => async (request) => {
    const started = performance.now()
    try {
      return await next(request)
    } catch (error) {
      logger.log(
        'warn',
        'A call to civil-os failed',
        {
          'rpc.method': `${request.service.typeName}/${request.method.name}`,
          'rpc.response.status_code': Code[ConnectError.from(error).code],
          'model_runner.duration_ms': Math.round(performance.now() - started),
        },
        'model_runner.civil_os.failed',
      )
      throw error
    }
  }
}
