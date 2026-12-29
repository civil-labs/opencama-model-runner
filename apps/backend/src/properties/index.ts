/**
 * Imported parcels and sales, read from their Parquet files with DuckDB. Every query
 * on them is in this folder, so that another database could take DuckDB's place.
 */
import { join } from 'node:path'
import type { DuckDBBlobValue } from '@duckdb/node-api'
import {
  NOT_VALUED,
  PARCEL_LAYER,
  UNASSIGNED,
  type ProjectSettings,
} from '@model-runner/contracts'
import type { DatasetSummary } from '../datasets/summary.ts'
import { column, DuckDB, Parameters, text, type DuckDBOptions } from './duckdb.ts'
import { fieldOf, groupOf, saleCounts, valueOf } from './rules.ts'
import { degrees, TILE_BUFFER, TILE_UNITS, tileArea, type Tile } from './tiles.ts'

export { UnknownField } from './rules.ts'

/** Where the worker puts what it prepared, in a dataset's folder. */
const PREPARED = 'prepared'
/** How many of a field's values are listed, the most common first. */
const VALUES_SHOWN = 500

/** An imported dataset: its folder on the volume, and what's in it. */
export interface Imported {
  folder: string
  summary: DatasetSummary
}

/** [west, south, east, north], in degrees. */
export type Bounds = [number, number, number, number]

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

  /** [west, south, east, north] of all parcels in degrees, or null if none has a shape. */
  async bounds({ folder }: Imported): Promise<Bounds | null> {
    type Box = { min_x: number | null; min_y: number; max_x: number; max_y: number }
    const [box] = await this.#db.query<Box>(`
      select min(min_x) as min_x, min(min_y) as min_y, max(max_x) as max_x, max(max_y) as max_y
      from ${this.#file(folder, 'parcels')}`)
    if (!box || box.min_x === null) return null
    return [...degrees(box.min_x, box.min_y), ...degrees(box.max_x, box.max_y)]
  }

  /** A parcel's characteristics that aren't blank, and where it is, in degrees. */
  async parcel({ folder, summary }: Imported, id: string) {
    const p = new Parameters()
    const values = summary.fields.map((field, index) => {
      const { value, blank } = valueOf(field)
      return `case when ${blank} then null else ${value} end as "${index}"`
    })
    const [row] = await this.#db.query<Record<string, string | number | boolean | null>>(
      `select address, min_x, min_y, max_x, max_y, ${values.join(', ')}
      from ${this.#file(folder, 'parcels')} where parcel_id = ${p.add(id)}`,
      p,
    )
    if (!row) return null
    const [west, south, east, north] = [row.min_x, row.min_y, row.max_x, row.max_y].map(Number)
    const box: Bounds = [...degrees(west!, south!), ...degrees(east!, north!)]
    return {
      address: row.address as string | null,
      box: row.min_x === null ? null : box,
      values: summary.fields.flatMap(({ name }, index) => {
        const value = row[index]!
        return value === null ? [] : [{ field: name, value }]
      }),
    }
  }

  /**
   * One map tile, with parcels' IDs and shapes. A shape too small to see, and every one
   * when zoomed out, is a point.
   */
  async tile(folder: string, tile: Tile): Promise<Uint8Array> {
    const { box, buffer, smallest } = tileArea(tile)
    const [west, south, east, north] = box
    const p = new Parameters()
    const envelope = `ST_Extent(ST_MakeEnvelope(${p.list(box)}))`
    const small = `greatest(max_x - min_x, max_y - min_y) < ${p.add(smallest)}`
    // The bounds come first, so that most of the file is never read.
    const [row] = await this.#db.query<{ tile: DuckDBBlobValue | null }>(
      `select ST_AsMVT(features, '${PARCEL_LAYER}', ${TILE_UNITS}, 'geom') as tile from (
        select parcel_id as id, ST_AsMVTGeom(
          case when ${small} then ST_Point(point_x, point_y) else ST_GeomFromWKB(shape) end,
          ${envelope}, ${TILE_UNITS}, ${TILE_BUFFER}, true) as geom
        from ${this.#file(folder, 'parcels')}
        where max_x >= ${p.add(west - buffer)} and min_x <= ${p.add(east + buffer)}
          and max_y >= ${p.add(south - buffer)} and min_y <= ${p.add(north + buffer)}
      ) features where geom is not null`,
      p,
    )
    return row?.tile?.bytes ?? new Uint8Array()
  }

  #file(folder: string, name: 'parcels' | 'sales'): string {
    const path = join(this.#volume, folder, PREPARED, `${name}.parquet`)
    return `read_parquet(${text(path)}, file_row_number = true)`
  }
}
