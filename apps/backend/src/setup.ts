/** Sets up the database, then exits. Run it before the backend and workers start. */
import { z } from 'zod'
import { readLoggingConfig } from './config.ts'
import { setUpDatabase } from './db/migrate.ts'
import { createLogger, exceptionAttributes } from './logging/logger.ts'

const logger = createLogger(readLoggingConfig(process.env))
try {
  const url = z.url({ error: 'MIGRATOR_DATABASE_URL is missing or not valid' })
  await setUpDatabase(url.parse(process.env.MIGRATOR_DATABASE_URL), {
    backend: process.env.BACKEND_DATABASE_PASSWORD,
    worker: process.env.WORKER_DATABASE_PASSWORD,
  })
  logger.log('info', 'Database is up to date', {}, 'model_runner.database.ready')
} catch (error) {
  logger.log('fatal', 'Could not set up the database', exceptionAttributes(error))
  process.exitCode = 1
}
await logger.close()
