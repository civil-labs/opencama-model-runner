/**
 * Brings the database up to date: the migrations, then the roles. It connects as
 * the migrator, and runs before the backend and workers start.
 */
import { readFile } from 'node:fs/promises'
import { fileURLToPath } from 'node:url'
import { drizzle } from 'drizzle-orm/node-postgres'
import { migrate } from 'drizzle-orm/node-postgres/migrator'
import pg from 'pg'

export interface Passwords {
  backend?: string | undefined
  worker?: string | undefined
}

/** Any number will do, as long as every setup uses the same one. */
const SETUP_LOCK = 4320

export async function setUpDatabase(
  url: string,
  passwords: Passwords = {},
  root = new URL('../../', import.meta.url),
): Promise<void> {
  const client = new pg.Client({ connectionString: url })
  await client.connect()
  try {
    // Two setups at once would both try the same migration.
    await client.query('select pg_advisory_lock($1)', [SETUP_LOCK])
    await migrate(drizzle(client), {
      migrationsFolder: fileURLToPath(new URL('migrations', root)),
    })
    await client.query(await readFile(new URL('src/db/roles.sql', root), 'utf8'))
    for (const role of ['backend', 'worker'] as const) {
      const password = passwords[role]
      if (!password) continue
      await client.query(
        `alter role ${client.escapeIdentifier(`model_runner_${role}`)} password ${client.escapeLiteral(password)}`,
      )
    }
  } finally {
    await client.end()
  }
}
