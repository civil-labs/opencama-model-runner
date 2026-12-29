import { trpcServer } from '@hono/trpc-server'
import { Code, ConnectError } from '@connectrpc/connect'
import { Hono, type Context } from 'hono'
import { HTTPException } from 'hono/http-exception'
import type { ApiContext } from './api/procedures.ts'
import { appRouter } from './api/router.ts'
import { downloadRoutes } from './api/downloads.ts'
import { tileRoutes } from './api/tiles.ts'
import { IdentityProvider } from './auth/oidc.ts'
import { authRoutes, checkOrigin, loadSession } from './auth/routes.ts'
import { Sessions, type Session } from './auth/sessions.ts'
import { civilOs } from './civil-os/client.ts'
import type { Config } from './config.ts'
import type { Database } from './db/index.ts'
import { FRONTEND, securityHeaders, serveFrontend } from './frontend.ts'
import { exceptionAttributes, type Logger } from './logging/logger.ts'
import { HEALTH_PATH, logRequests } from './logging/requests.ts'
import type { Properties } from './properties/index.ts'

export interface Services {
  config: Config
  db: Database
  logger: Logger
  properties: Properties
  /** Queues the import of a dataset whose files have arrived. */
  importDataset: (datasetId: string, userId: string) => Promise<void>
}

export interface AppEnv {
  Variables: { userId: string | undefined; session: Session | undefined }
}

export function createApp(services: Services, frontend = FRONTEND) {
  const { config, logger } = services
  const idp = new IdentityProvider(config, logger)
  const auth = { config, logger, idp, sessions: new Sessions(services, idp) }
  const app = new Hono<AppEnv>()

  app.use(securityHeaders(config))
  app.use('/api/*', logRequests(logger))
  app.get(HEALTH_PATH, (c) => c.json({ status: 'ok' }))
  app.use('/api/*', checkOrigin(config))
  app.route('/api/auth', authRoutes(auth))
  app.use('/api/*', loadSession(auth))
  app.use(
    '/api/trpc/*',
    trpcServer({
      endpoint: '/api/trpc',
      router: appRouter,
      createContext: (_, c: Context<AppEnv>) => {
        const session = c.get('session')
        const accessToken = async () => {
          const token = session && (await auth.sessions.accessToken(session.idHash))
          if (!token) throw new ConnectError('The session has ended', Code.Canceled)
          return token
        }
        const context: ApiContext = {
          ...services,
          session,
          civilOs: civilOs({ url: config.CIVIL_OS_URL, logger, accessToken }),
        }
        return { ...context }
      },
      onError({ error }) {
        // The rest are the caller's mistakes, which they're told about.
        if (error.code !== 'INTERNAL_SERVER_ERROR') return
        logger.log('error', 'API call failed', exceptionAttributes(error.cause ?? error))
      },
    }),
  )
  app.route('/api/tiles', tileRoutes(services))
  app.route('/api/runs', downloadRoutes(services))
  app.all('/api/*', (c) => c.json({ error: 'Not found' }, 404))
  app.route('/', serveFrontend(frontend))

  app.onError((error, c) => {
    if (error instanceof HTTPException) return error.getResponse()
    logger.log('error', 'Request failed', exceptionAttributes(error))
    return c.json({ error: 'Something went wrong' }, 500)
  })
  return app
}
