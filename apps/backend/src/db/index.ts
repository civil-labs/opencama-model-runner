import { drizzle } from 'drizzle-orm/node-postgres'
import pg from 'pg'
import * as schema from './schema.ts'

export * as tables from './schema.ts'

export function openDatabase(url: string) {
  const pool = new pg.Pool({ connectionString: url, max: 10 })
  return drizzle(pool, { schema, casing: 'snake_case' })
}
export type Database = ReturnType<typeof openDatabase>
