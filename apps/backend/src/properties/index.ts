/**
 * Imported parcels and sales, read from their Parquet files with DuckDB. Every query
 * on them is in this folder, so that another database could take DuckDB's place.
 */
import { join } from 'node:path'
import type { ProjectSettings } from '@model-runner/contracts'
import type { DatasetSummary } from '../datasets/summary.ts'
import { column, DuckDB, Parameters, text, type DuckDBOptions } from './duckdb.ts'
import { fieldOf, groupOf, NOT_VALUED, saleCounts, UNASSIGNED, valueOf } from './rules.ts'

export { NOT_VALUED, UNASSIGNED, UnknownField } from './rules.ts'

/** Where the worker puts what it prepared, in a dataset's folder. */
const PREPARED = 'prepared'
/** How many of a field's values are listed, the most common first. */
const VALUES_SHOWN = 500

/** An imported dataset: its folder on the volume, and what's in it. */
export interface Imported {
  folder: string
  summary: DatasetSummary
}

export interface GroupCounts {
  parcels: number
  /** Sales that count, by the project's sale rules. */
  improvedSales: number
  vacantSales: number
}

export class Properties {
  readonly #db: DuckDB
  readonly #volume: string

  constructor(options: DuckDBOptions) {
    this.#db = new DuckDB(options)
    this.#volume = options.volume
  }

  async open(): Promise<void> {
    await this.#db.open()
  }

  /** How many parcels and sales have each field, out of those that could. */
  async completeness({ folder, summary }: Imported) {
    const count = async (file: 'parcels' | 'sales') => {
      const counts = summary.fields.map(({ name, building }, index) => {
        const has = `${column(name)} is not null`
        return `count_if(${building ? `not is_vacant and ${has}` : has})::integer as "${index}"`
      })
      const [row] = await this.#db.query<Record<string, number>>(`
        select count(*)::integer as "all", count_if(not is_vacant)::integer as improved,
          ${counts.join(', ')}
        from ${this.#file(folder, file)}`)
      return row!
    }
    const [parcels, sales] = await Promise.all([count('parcels'), count('sales')])
    const share = (row: Record<string, number>, index: number, building: boolean) => {
      const of = building ? row.improved! : row.all!
      return { has: row[index]!, of }
    }
    return summary.fields.map(({ name, building }, index) => ({
      name,
      parcels: share(parcels, index, building),
      sales: share(sales, index, building),
    }))
  }

  /** A field's values, with how many parcels have each. */
  async values({ folder, summary }: Imported, fieldName: string) {
    const { value, blank } = valueOf(fieldOf(summary, fieldName))
    const rows = await this.#db.query<{ value: string | boolean | null; parcels: number }>(`
      select case when ${blank} then null else ${value} end as value, count(*)::integer as parcels
      from ${this.#file(folder, 'parcels')}
      group by 1 order by 2 desc, 1 limit ${VALUES_SHOWN + 1}`)
    return {
      values: rows.flatMap(({ value, parcels }) => (value === null ? [] : [{ value, parcels }])),
      blank: rows.find(({ value }) => value === null)?.parcels ?? 0,
    }
  }

  /** The parcels' IDs, in the order that `preview` lists their groups. */
  async parcelIds({ folder }: Imported): Promise<string[]> {
    const rows = await this.#db.query<{ parcel_id: string }>(`
      select parcel_id from ${this.#file(folder, 'parcels')} order by file_row_number`)
    return rows.map(({ parcel_id }) => parcel_id)
  }

  /**
   * Which group each parcel lands in: its place in the list, or UNASSIGNED or
   * NOT_VALUED. A sale goes with its parcel.
   */
  async preview({ folder, summary }: Imported, settings: ProjectSettings) {
    const { groups, units } = settings
    const forParcels = new Parameters()
    const forSales = new Parameters()
    const grouped = (parameters: Parameters) => `
      select parcel_id, file_row_number, ${groupOf(groups, units, summary, parameters)} as place
      from ${this.#file(folder, 'parcels')}`
    const [parcels, sales] = await Promise.all([
      this.#db.query<{ place: number }>(
        `select place from (${grouped(forParcels)}) order by file_row_number`,
        forParcels,
      ),
      this.#db.query<{ place: number; is_vacant: boolean; sales: number }>(
        `with grouped as (${grouped(forSales)}),
          counted as (
            select parcel_id, is_vacant from ${this.#file(folder, 'sales')}
            where ${saleCounts(settings, forSales)}
          )
        select place, is_vacant, count(*)::integer as sales
        from counted join grouped using (parcel_id) group by all`,
        forSales,
      ),
    ])
    const places = parcels.map(({ place }) => place)
    const parcelsIn = new Map<number, number>()
    for (const place of places) parcelsIn.set(place, (parcelsIn.get(place) ?? 0) + 1)
    const countsOf = (place: number): GroupCounts => {
      const count = (vacant: boolean) =>
        sales.find((row) => row.place === place && row.is_vacant === vacant)?.sales ?? 0
      return {
        parcels: parcelsIn.get(place) ?? 0,
        improvedSales: count(false),
        vacantSales: count(true),
      }
    }
    return {
      places,
      groups: groups.map((_, index) => countsOf(index)),
      unassigned: countsOf(UNASSIGNED),
      notValued: parcelsIn.get(NOT_VALUED) ?? 0,
    }
  }

  #file(folder: string, name: 'parcels' | 'sales'): string {
    const path = join(this.#volume, folder, PREPARED, `${name}.parquet`)
    return `read_parquet(${text(path)}, file_row_number = true)`
  }
}
