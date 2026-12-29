import type { Context, MiddlewareHandler } from 'hono'
import { matchedRoutes } from 'hono/route'
import type { AppEnv } from '../app.ts'
import type { Logger } from './logger.ts'
import { newSpan, withTrace } from './trace.ts'

export const HEALTH_PATH = '/api/health'

/** Gives each API request a trace, and logs it when it finishes. */
export function logRequests(logger: Logger): MiddlewareHandler<AppEnv> {
  return (c, next) =>
    withTrace(newSpan(c.req.header('traceparent')), async () => {
      const started = performance.now()
      await next()
      if (c.req.path === HEALTH_PATH) return
      const status = c.res.status
      const userId = c.get('userId')
      logger.log(
        status >= 500 ? 'error' : 'info',
        'Request finished',
        {
          'http.request.method': c.req.method,
          'http.route': routeOf(c),
          // Without the query string, which can hold sign-in codes.
          'url.path': c.req.path,
          'http.response.status_code': status,
          'model_runner.duration_ms': Math.round(performance.now() - started),
          ...(userId && { 'user.id': userId }),
        },
        'model_runner.request.finished',
      )
    })
}

/** The most specific route that matched: middleware and the 404 match `/api/*` too. */
function routeOf(c: Context): string {
  return matchedRoutes(c).reduce((best, { path }) => (path.length > best.length ? path : best), '')
}
