import { trpcServer } from '@hono/trpc-server'
import { Hono, type Context } from 'hono'
import { HTTPException } from 'hono/http-exception'
import { appRouter, type ApiContext } from './api/router.ts'
import type { Config } from './config.ts'
import type { Database } from './db/index.ts'
import { FRONTEND, securityHeaders, serveFrontend } from './frontend.ts'
import { exceptionAttributes, type Logger } from './logging/logger.ts'
import { HEALTH_PATH, logRequests } from './logging/requests.ts'

export interface Services {
  config: Config
  db: Database
  logger: Logger
}

export interface AppEnv {
  Variables: { userId: string | undefined }
}

export function createApp(services: Services, frontend = FRONTEND) {
  const { config, logger } = services
  const app = new Hono<AppEnv>()

  app.use(securityHeaders(config))
  app.use('/api/*', logRequests(logger))
  app.get(HEALTH_PATH, (c) => c.json({ status: 'ok' }))
  app.use(
    '/api/trpc/*',
    trpcServer({
      endpoint: '/api/trpc',
      router: appRouter,
      createContext: (_, c: Context<AppEnv>) => {
        const context: ApiContext = { ...services, userId: c.get('userId') }
        return { ...context }
      },
      onError({ error }) {
        // The rest are the caller's mistakes, which they're told about.
        if (error.code !== 'INTERNAL_SERVER_ERROR') return
        logger.log('error', 'API call failed', exceptionAttributes(error.cause ?? error))
      },
    }),
  )
  app.all('/api/*', (c) => c.json({ error: 'Not found' }, 404))
  app.route('/', serveFrontend(frontend))

  app.onError((error, c) => {
    if (error instanceof HTTPException) return error.getResponse()
    logger.log('error', 'Request failed', exceptionAttributes(error))
    return c.json({ error: 'Something went wrong' }, 500)
  })
  return app
}
