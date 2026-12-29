/**
 * Downloads DuckDB's spatial extension, so the app never has to: into the image while
 * it's built, or into DuckDB's own folder for development and tests.
 *
 *   node install-spatial.mjs [folder]
 */
import { DuckDBInstance } from '@duckdb/node-api'

const [, , folder] = process.argv
const db = await DuckDBInstance.create(':memory:', folder ? { extension_directory: folder } : {})
const connection = await db.connect()
await connection.run('install spatial')
