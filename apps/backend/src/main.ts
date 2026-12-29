import { serve } from '@hono/node-server'
import { createApp } from './app.ts'
import { ConfigError, readConfig, readLoggingConfig } from './config.ts'
import { DownloadFailed } from './datasets/download.ts'
import { failInterrupted } from './datasets/index.ts'
import { openDatabase } from './db/index.ts'
import { createLogger, exceptionAttributes } from './logging/logger.ts'

const logger = createLogger(readLoggingConfig(process.env))

async function start(): Promise<void> {
  const config = readConfig(process.env)
  const db = openDatabase(config.DATABASE_URL)
  // A connection lost while idle isn't fatal: the pool opens another.
  db.$client.on('error', (error) => {
    logger.log('warn', 'Lost a database connection', exceptionAttributes(error))
  })
  await db.$client.query('select 1')

  await failInterrupted({ db })

  // The job that imports a dataset arrives with the queue, in the plan's PR 3.
  const importDataset = () =>
    Promise.reject(new DownloadFailed("This version can't import datasets yet."))
  const app = createApp({ config, db, logger, importDataset })
  const server = serve({ fetch: app.fetch, port: config.PORT })
  logger.log('info', 'Started', { 'server.port': config.PORT }, 'model_runner.started')

  const stop = () => {
    logger.log('info', 'Stopping', {}, 'model_runner.stopping')
    server.close(() => {
      void db.$client
        .end()
        .then(() => logger.close())
        .then(() => process.exit(0))
    })
  }
  process.once('SIGTERM', stop)
  process.once('SIGINT', stop)
}

start().catch(async (error: unknown) => {
  const settings = error instanceof ConfigError ? error.settings : undefined
  logger.log('fatal', 'Could not start', {
    ...exceptionAttributes(error),
    ...(settings && { 'model_runner.settings': settings }),
  })
  await logger.close()
  process.exit(1)
})
