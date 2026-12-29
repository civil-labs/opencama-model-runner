import { serve } from '@hono/node-server'
import { createApp } from './app.ts'
import { ConfigError, readConfig, readLoggingConfig } from './config.ts'
import { failInterrupted } from './datasets/index.ts'
import { openDatabase } from './db/index.ts'
import { addJob } from './jobs/index.ts'
import { createLogger, exceptionAttributes } from './logging/logger.ts'
import { Properties } from './properties/index.ts'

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
  const properties = new Properties({
    volume: config.VOLUME_PATH,
    extensions: config.DUCKDB_EXTENSIONS,
  })
  await properties.open()

  const importDataset = async (datasetId: string, userId: string) => {
    await addJob({ db, logger }, { kind: 'import_dataset', datasetId, userId })
  }
  const app = createApp({ config, db, logger, properties, importDataset })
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
