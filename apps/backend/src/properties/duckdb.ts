/** DuckDB, locked down: it can read the volume's files, and can't change its own settings. */
import { DuckDBInstance, type DuckDBConnection, type DuckDBValue } from '@duckdb/node-api'

const MEMORY = '1GB'

export interface DuckDBOptions {
  /** The only folder it can use. */
  volume: string
  /** Where its extensions are. By default, DuckDB's own folder in the user's home. */
  extensions?: string | undefined
}

export class DuckDB {
  readonly #options: DuckDBOptions
  #opening: Promise<DuckDBInstance> | undefined

  constructor(options: DuckDBOptions) {
    this.#options = options
  }

  /** Happens by itself on the first query. Call it at startup to find problems then. */
  open(): Promise<DuckDBInstance> {
    return (this.#opening ??= open(this.#options))
  }

  /**
   * Each query has a connection of its own, since one runs a query at a time.
   * Values go in as parameters, from a Parameters.
   */
  async query<Row>(sql: string, parameters = new Parameters()): Promise<Row[]> {
    const connection: DuckDBConnection = await (await this.open()).connect()
    try {
      const result = await connection.runAndReadAll(sql, parameters.values)
      return result.getRowObjects() as Row[]
    } finally {
      connection.closeSync()
    }
  }
}

async function open({ volume, extensions }: DuckDBOptions): Promise<DuckDBInstance> {
  const instance = await DuckDBInstance.create(':memory:', {
    memory_limit: MEMORY,
    // Nothing is written to disk, even when memory runs out.
    temp_directory: '',
    // The spatial extension is in the image. Nothing is ever downloaded.
    autoinstall_known_extensions: 'false',
    autoload_known_extensions: 'false',
    ...(extensions && { extension_directory: extensions }),
  })
  const connection = await instance.connect()
  try {
    await connection.run('load spatial')
    await connection.run(`set allowed_directories = [${text(volume)}]`)
    await connection.run('set enable_external_access = false')
    await connection.run('set lock_configuration = true')
  } finally {
    connection.closeSync()
  }
  return instance
}

/** A query's values, which are never part of its text. */
export class Parameters {
  readonly values: DuckDBValue[] = []

  /** Returns what stands for it in the query. */
  add(value: string | number | boolean): string {
    this.values.push(value)
    return `$${this.values.length}`
  }

  list(values: readonly (string | number | boolean)[]): string {
    return values.map((value) => this.add(value)).join(', ')
  }
}

/** For the few places that can't take a parameter: a setting, a file and a column. */
export const text = (value: string) => `'${value.replaceAll("'", "''")}'`
export const column = (name: string) => `"${name.replaceAll('"', '""')}"`
