/**
 * Imported parcels and sales, read from their Parquet files with DuckDB. Every query
 * on them is in this folder, so that another database could take DuckDB's place.
 */
import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import type { DuckDBBlobValue } from '@duckdb/node-api'
import {
  NOT_VALUED,
  PARCEL_LAYER,
  UNASSIGNED,
  type ProjectSettings,
  type SaleStatus,
} from '@model-runner/contracts'
import type { DatasetSummary } from '../datasets/summary.ts'
import type { SaleDecisions } from '../db/schema.ts'
import { column, DuckDB, Parameters, text, type DuckDBOptions } from './duckdb.ts'
import { fieldOf, groupOf, saleReason, valueOf } from './rules.ts'
import { variablesOf, type Variable } from './variables.ts'
import { degrees, TILE_BUFFER, TILE_UNITS, tileArea, type Tile } from './tiles.ts'

export { UnknownField } from './rules.ts'

/** Where the worker puts what it prepared, in a dataset's folder. */
const PREPARED = 'prepared'
/** How many of a field's values are listed, the most common first. */
const VALUES_SHOWN = 500
const SALES_PER_PAGE = 50
const CSV_COLUMNS = ['parcel_id', 'legacy_id', 'model_group', 'market_value']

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

export interface Ratio {
  parcelId: string
  group: string
  /** The office's value. */
  value: number
  /** Brought to the valuation date, if the group's prices are. */
  price: number
}

/** What to divide a value by, if anything. */
export const measures = ['total', 'building', 'land'] as const
export type Measure = (typeof measures)[number]

export interface SaleFilter {
  /** A group's ID, or null for sales in none. */
  group?: string | null | undefined
  status?: SaleStatus | undefined
  parcelId?: string | undefined
}

interface SaleRow {
  id: string
  parcelId: string
  address: string | null
  /** A date, in the project's time zone. */
  soldOn: string
  price: number | null
  /** From the last check, if the sale was used in it. */
  adjustedPrice: number | null
  parcels: number
  /** Lists, as JSON. */
  codes: string
  flags: string
  place: number
  status: SaleStatus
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

  /** How much each group's parcels and used sales have of each variable, in the groups' order. */
  async variables(dataset: Imported, settings: ProjectSettings, decisions: SaleDecisions) {
    const variables = variablesOf(dataset.summary, settings)
    const forParcels = new Parameters()
    const forSales = new Parameters()
    // A vacant parcel has no building to know about.
    const counted = ({ building }: Variable) => (building ? 'not is_vacant' : 'true')
    const about = variables.map(
      (v, i) => `count_if(${counted(v)})::integer as "of${i}",
        count_if(${counted(v)} and ${column(v.column)} is not null)::integer as "has${i}",
        count(distinct ${column(v.column)}) filter (${counted(v)})::integer as "values${i}"`,
    )
    const blank = variables.map(
      (v, i) =>
        `count_if(${counted(v)} and ${column(v.column)} is null)::integer as "blankSales${i}"`,
    )
    type Row = Record<string, number> & { place: number }
    const [parcels, sales] = await Promise.all([
      this.#db.query<Row>(
        `select place, ${about.join(', ')}
        from (select *, ${groupOf(settings.groups, settings.units, dataset.summary, forParcels)}
            as place from ${this.#file(dataset.folder, 'parcels')})
        group by place`,
        forParcels,
      ),
      this.#db.query<Row>(
        `select place, ${blank.join(', ')}
        from (${this.#sales(dataset, settings, decisions, null, forSales)})
        where reason is null group by place`,
        forSales,
      ),
    ])
    return settings.groups.map((_, place) => {
      const rows = [parcels, sales].map((all) => all.find((row) => row.place === place))
      const count = (name: string) => rows.reduce((sum, row) => sum + (row?.[name] ?? 0), 0)
      return variables.map((variable, i) => ({
        ...variable,
        has: count(`has${i}`),
        of: count(`of${i}`),
        values: count(`values${i}`),
        blankSales: count(`blankSales${i}`),
      }))
    })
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
  async preview(dataset: Imported, settings: ProjectSettings, decisions: SaleDecisions) {
    const { groups } = settings
    const forParcels = new Parameters()
    const forSales = new Parameters()
    const [parcels, sales] = await Promise.all([
      this.#db.query<{ place: number }>(
        `select place from (${this.#grouped(dataset, settings, forParcels)})
        order by file_row_number`,
        forParcels,
      ),
      this.#db.query<{ place: number; is_vacant: boolean; sales: number }>(
        `select place, is_vacant, count(*)::integer as sales
        from (${this.#sales(dataset, settings, decisions, null, forSales)})
        where reason is null group by all`,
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

  /** How many sales each group has with each status, and those in no group at UNASSIGNED. */
  async salesByStatus(
    dataset: Imported,
    settings: ProjectSettings,
    decisions: SaleDecisions,
    checkFolder: string | null,
  ) {
    const p = new Parameters()
    return this.#db.query<{ place: number; status: SaleStatus; sales: number }>(
      `select place, status, count(*)::integer as sales
      from (${this.#sales(dataset, settings, decisions, checkFolder, p)}) group by all`,
      p,
    )
  }

  #grouped({ folder, summary }: Imported, settings: ProjectSettings, p: Parameters): string {
    const { groups, units } = settings
    return `select parcel_id, file_row_number, address, existing_value, size_missing,
      ${groupOf(groups, units, summary, p)} as place from ${this.#file(folder, 'parcels')}`
  }

  /**
   * Every sale once, with its status. A sale goes with its parcel's group, and one of
   * several parcels with its first's. Flags are the last check's, whatever has changed.
   */
  #sales(
    dataset: Imported,
    settings: ProjectSettings,
    decisions: SaleDecisions,
    checkFolder: string | null,
    p: Parameters,
  ): string {
    const kept = Object.keys(decisions).filter((id) => decisions[id] === 'keep')
    // Some flags are only remarks. The others leave a sale out, unless it's kept.
    const flags = checkFolder
      ? `(select sale_id, list(reason) as flags, bool_or(kept or dropped) as is_flagged
          from ${this.#checked(checkFolder, 'flags')}
          where "check" <> 'excluded' group by sale_id)`
      : `(select null::varchar as sale_id, []::varchar[] as flags, false as is_flagged where false)`
    const checked = checkFolder
      ? `(select sale_id, status as checked, price_time_adjusted, in_ratio_study
          from ${this.#checked(checkFolder, 'sales')})`
      : `(select null::varchar as sale_id, null::varchar as checked,
          null::double as price_time_adjusted, false as in_ratio_study where false)`
    const notKept = kept.length ? `sale_id not in (${p.list(kept)})` : 'true'
    return `
      select * replace (greatest(coalesce(place, ${UNASSIGNED}), ${UNASSIGNED}) as place),
        case when reason is not null then reason
        when is_flagged and ${notKept} then 'flagged'
        when place = ${UNASSIGNED} then 'no_group'
        when checked = 'other' then 'other' else 'used' end as status
      from (
        select *, ${saleReason(settings, decisions, p)} as reason
        from (
          select s.*, g.place, g.address, g.existing_value, f.flags, f.is_flagged,
            c.checked, c.price_time_adjusted, c.in_ratio_study
          from (select distinct on (sale_id) * from ${this.#file(dataset.folder, 'sales')}
            order by sale_id, file_row_number) s
          left join (${this.#grouped(dataset, settings, p)}) g using (parcel_id)
          left join ${flags} f using (sale_id)
          left join ${checked} c using (sale_id)
        )
      )`
  }

  /** What a page of sales shows, the newest first, and where the next page starts. */
  async sales(
    dataset: Imported,
    settings: ProjectSettings,
    decisions: SaleDecisions,
    checkFolder: string | null,
    filter: SaleFilter,
    from: number,
  ) {
    const p = new Parameters()
    const rows = await this.#db.query<SaleRow>(
      `select sale_id as id, parcel_id as "parcelId", address, strftime(
          sold_at at time zone ${p.add(settings.time_zone)}, '%Y-%m-%d') as "soldOn",
        price::double as price, price_time_adjusted::double as "adjustedPrice",
        parcel_count::integer as parcels, to_json(codes)::varchar as codes,
        to_json(coalesce(flags, []))::varchar as flags,
        place, status
      from (${this.#sales(dataset, settings, decisions, checkFolder, p)})
      where ${matching(filter, settings, p)}
      order by sold_at desc, sale_id
      limit ${SALES_PER_PAGE + 1} offset ${p.add(from)}`,
      p,
    )
    return {
      sales: rows.slice(0, SALES_PER_PAGE).map((row) => ({
        ...row,
        codes: JSON.parse(row.codes) as string[],
        flags: JSON.parse(row.flags) as string[],
      })),
      next: rows.length > SALES_PER_PAGE ? from + SALES_PER_PAGE : null,
    }
  }

  /** Parcels with sales, once each: with one that's used, else a flagged one, else others. */
  async soldParcels(
    dataset: Imported,
    settings: ProjectSettings,
    decisions: SaleDecisions,
    checkFolder: string | null,
    filter: SaleFilter,
  ) {
    const p = new Parameters()
    const rows = await this.#db.query<{ id: string; used: boolean; flagged: boolean }>(
      `select parcel_id as id, bool_or(status = 'used') as used,
        bool_or(status = 'flagged') as flagged
      from (${this.#sales(dataset, settings, decisions, checkFolder, p)})
      where ${matching(filter, settings, p)} group by 1 order by 1`,
      p,
    )
    const ids = (wanted: (row: (typeof rows)[number]) => boolean) =>
      rows.filter(wanted).map(({ id }) => id)
    return {
      used: ids((row) => row.used),
      flagged: ids((row) => row.flagged && !row.used),
      leftOut: ids((row) => !row.flagged && !row.used),
    }
  }

  /**
   * The existing values against what parcels sold for, for the sales in a check's ratio
   * studies, the oldest first.
   */
  async ratios({ folder }: Imported, checkFolder: string) {
    return this.#db.query<Ratio>(`
      select c.parcel_id as "parcelId", c.model_group as "group",
        p.existing_value::double as value, c.price_time_adjusted::double as price
      from ${this.#checked(checkFolder, 'sales')} c
      join ${this.#file(folder, 'parcels')} p using (parcel_id)
      join (select distinct sale_id, sold_at from ${this.#file(folder, 'sales')}) s using (sale_id)
      where c.in_ratio_study and p.existing_value > 0
      order by s.sold_at, c.sale_id`)
  }

  /**
   * A run's values, or values for each square meter, in the order of `parcelIds`. One is
   * null if the run gave the parcel no value, or nobody knows its size.
   */
  async runValues(
    { folder }: Imported,
    runFolder: string,
    settings: ProjectSettings,
    measure: Measure,
  ) {
    const by = {
      total: '1',
      building: 'nullif(p.bldg_area_sq_m, 0)',
      land: 'nullif(p.land_area_sq_m, 0)',
    }[measure]
    const p = new Parameters()
    const ids = settings.groups.map(({ id }) => id)
    const place = ids.length
      ? `coalesce(list_position([${p.list(ids)}], v.model_group), 0) - 1`
      : `${UNASSIGNED}`
    const rows = await this.#db.query<{ place: number; value: number | null }>(
      `select (${place})::integer as place, round((v.market_value / ${by})::double, 2) as value
      from ${this.#file(folder, 'parcels')} p
      left join ${this.#ran(runFolder, 'predictions')} v using (parcel_id)
      order by p.file_row_number`,
      p,
    )
    return { places: rows.map((row) => row.place), values: rows.map((row) => row.value) }
  }

  /** What a run made of a parcel: each model's value, and its sales, the newest first. */
  async runParcel(
    { folder }: Imported,
    runFolder: string,
    { time_zone: timeZone }: ProjectSettings,
    id: string,
  ) {
    const [ofModels, ofSales, ofParcel] = [new Parameters(), new Parameters(), new Parameters()]
    const [models, sales, [parcel]] = await Promise.all([
      this.#db.query<{ group: string; model: string; value: number }>(
        `select model_group as "group", model, market_value::double as value
        from ${this.#ran(runFolder, 'model_predictions')} where parcel_id = ${ofModels.add(id)}`,
        ofModels,
      ),
      this.#db.query<{ soldOn: string; price: number | null; adjustedPrice: number | null }>(
        `select strftime(s.sold_at at time zone ${ofSales.add(timeZone)}, '%Y-%m-%d') as "soldOn",
          s.price::double as price, r.price_time_adjusted::double as "adjustedPrice"
        from ${this.#file(folder, 'sales')} s
        left join ${this.#ran(runFolder, 'sales')} r using (sale_id)
        where s.parcel_id = ${ofSales.add(id)} order by s.sold_at desc, s.sale_id`,
        ofSales,
      ),
      this.#db.query<{ existing: number | null }>(
        `select existing_value::double as existing from ${this.#file(folder, 'parcels')}
        where parcel_id = ${ofParcel.add(id)}`,
        ofParcel,
      ),
    ])
    return {
      group: models[0]?.group ?? null,
      models: models.map(({ model, value }) => ({ model, value })),
      existing: parcel?.existing ?? null,
      sales,
    }
  }

  /** A run's values as CSV, with the office's own numbers for its parcels. */
  async runCsv(folder: string, runFolder: string): Promise<string> {
    const rows = await this.#db.query<Record<string, string | number | null>>(`
      select v.parcel_id, p.legacy_id, v.model_group, round(v.market_value::double, 2) as market_value
      from ${this.#ran(runFolder, 'predictions')} v
      left join ${this.#file(folder, 'parcels')} p using (parcel_id)
      order by p.legacy_id, v.parcel_id`)
    const cell = (value: string | number | null) => {
      const content = String(value ?? '')
      return /[",\r\n]/.test(content) ? `"${content.replaceAll('"', '""')}"` : content
    }
    const lines = rows.map((row) => CSV_COLUMNS.map((name) => cell(row[name] ?? null)).join(','))
    return [CSV_COLUMNS.join(','), ...lines, ''].join('\r\n')
  }

  /** A run's values, as the file that the worker wrote. */
  runParquet(runFolder: string): Promise<Buffer> {
    return readFile(join(this.#volume, runFolder, 'predictions.parquet'))
  }

  async hasSale({ folder }: Imported, saleId: string): Promise<boolean> {
    const p = new Parameters()
    const found = await this.#db.query(
      `select 1 from ${this.#file(folder, 'sales')} where sale_id = ${p.add(saleId)} limit 1`,
      p,
    )
    return found.length > 0
  }

  /** A file that a sales check wrote. */
  #checked(folder: string, name: 'flags' | 'sales'): string {
    return `read_parquet(${text(join(this.#volume, folder, `${name}.parquet`))})`
  }

  /** A file that a run wrote. */
  #ran(folder: string, name: 'predictions' | 'model_predictions' | 'sales'): string {
    return `read_parquet(${text(join(this.#volume, folder, `${name}.parquet`))})`
  }

  #file(folder: string, name: 'parcels' | 'sales'): string {
    const path = join(this.#volume, folder, PREPARED, `${name}.parquet`)
    return `read_parquet(${text(path)}, file_row_number = true)`
  }
}

function matching(filter: SaleFilter, { groups }: ProjectSettings, p: Parameters): string {
  const { group, status, parcelId } = filter
  // One that was just removed has no sales.
  const place = group ? groups.findIndex(({ id }) => id === group) : UNASSIGNED
  const isGone = Boolean(group) && place < 0
  return [
    ...(group === undefined ? [] : [isGone ? 'false' : `place = ${place}`]),
    ...(status ? [`status = ${p.add(status)}`] : []),
    ...(parcelId ? [`parcel_id = ${p.add(parcelId)}`] : []),
    'true',
  ].join(' and ')
}
