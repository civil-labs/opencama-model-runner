/** Starts one Postgres for all tests, with a database set up as the template for theirs. */
import { PostgreSqlContainer } from '@testcontainers/postgresql'
import type { TestProject } from 'vitest/node'
import { setUpDatabase } from '../db/migrate.ts'

declare module 'vitest' {
  interface ProvidedContext {
    postgresUrl: string
  }
}

export const POSTGRES_IMAGE = 'postgres:18-alpine'
export const TEMPLATE = 'model_runner_template'

export default async function setup(project: TestProject) {
  const container = await new PostgreSqlContainer(POSTGRES_IMAGE)
    .withDatabase(TEMPLATE)
    .withCommand(['postgres', '-c', 'fsync=off'])
    .start()
  const url = container.getConnectionUri()
  await setUpDatabase(url, { backend: 'backend', worker: 'worker' })
  project.provide('postgresUrl', url)
  return () => container.stop()
}
