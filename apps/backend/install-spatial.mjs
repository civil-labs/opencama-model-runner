/** Downloads DuckDB's spatial extension while the image is built, so the app never has to. */
import { DuckDBInstance } from '@duckdb/node-api'

const db = await DuckDBInstance.create(':memory:', { extension_directory: process.argv[2] })
const connection = await db.connect()
await connection.run('install spatial')
