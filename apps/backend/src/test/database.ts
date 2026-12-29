import { randomUUID } from 'node:crypto'
import pg from 'pg'
import { inject } from 'vitest'
import { openDatabase, type Database } from '../db/index.ts'
import { TEMPLATE } from './postgres.ts'

export type Role = 'migrator' | 'backend' | 'worker'

export interface TestDatabase {
  url: (role: Role) => string
  /** The app's own connection, as the backend. */
  db: Database
  close: () => Promise<void>
}

/** A database of its own, with every table and no rows. */
export async function testDatabase(): Promise<TestDatabase> {
  const server = new URL(inject('postgresUrl'))
  const name = `test_${randomUUID().replaceAll('-', '')}`
  const admin = new URL(server)
  admin.pathname = '/postgres'
  const client = new pg.Client({ connectionString: admin.href })
  await client.connect()
  await client.query(`create database ${name} template ${TEMPLATE}`)
  await client.end()
  const url = (role: Role) => {
    const at = new URL(server)
    at.pathname = `/${name}`
    if (role !== 'migrator') {
      at.username = `model_runner_${role}`
      at.password = role
    }
    return at.href
  }
  const db = openDatabase(url('backend'))
  return { url, db, close: () => db.$client.end() }
}
