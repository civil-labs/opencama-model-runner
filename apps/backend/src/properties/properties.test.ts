import { mkdir, readFile, rm, writeFile } from 'node:fs/promises'
import { basename, dirname, join } from 'node:path'
import {
  UNASSIGNED,
  type Condition,
  type ModelGroup,
  type ProjectSettings,
} from '@model-runner/contracts'
import { beforeAll, describe, expect, inject, it } from 'vitest'
import { datasetSummary, type DatasetSummary } from '../datasets/summary.ts'
import { exampleSettings } from '../test/rows.ts'
import { DuckDB, text } from './duckdb.ts'
import { Properties, UnknownField } from './index.ts'

const county = inject('county')
const volume = dirname(county)
const folder = basename(county)
const properties = new Properties({ volume })
let summary: DatasetSummary
beforeAll(async () => {
  const written = await readFile(join(county, 'prepared', 'dataset.json'), 'utf8')
  summary = datasetSummary.parse(JSON.parse(written))
})

const HOUSE = 'Single family residential'
const isOneOf = (field: string, ...values: (string | boolean)[]): Condition => ({
  field,
  op: 'is_one_of',
  values,
})
function withRules(...rules: Condition[][]): ProjectSettings {
  const groups = rules.map(
    (conditions, i): ModelGroup => ({ ...exampleSettings.groups[0]!, id: `g${i}`, conditions }),
  )
  return { ...exampleSettings, groups }
}
const preview = (...rules: Condition[][]) =>
  properties.preview({ folder, summary }, withRules(...rules), {})

describe('grouping', () => {
  it('puts a parcel in the first group it matches, and counts everything once', async () => {
    const found = await preview([isOneOf('land_use', HOUSE)], [{ field: 'land_use', op: 'is_not_blank' }])
    const total = found.groups.reduce((sum, { parcels }) => sum + parcels, 0)
    expect(total + found.unassigned.parcels + found.notValued).toBe(summary.counts.parcels)
    expect(found.notValued).toBe(summary.problems.no_building_size)
    expect(found.groups[0]!.parcels).toBeGreaterThan(found.groups[1]!.parcels)
    expect(found.groups[0]!.improvedSales).toBeGreaterThan(0)
    expect(found.places).toHaveLength((await properties.parcelIds({ folder, summary })).length)
  })

  it('reads values as values, whatever they look like', async () => {
    for (const value of ["'", "x') or true --", '"', "'; drop table parcels; --", '$1', '%']) {
      const { groups, unassigned } = await preview([isOneOf('land_use', value)])
      expect(groups[0]!.parcels, value).toBe(0)
      expect(unassigned.parcels).toBeGreaterThan(0)
      const either = await preview([isOneOf('land_use', value, HOUSE)])
      const alone = await preview([isOneOf('land_use', HOUSE)])
      expect(either.places, value).toEqual(alone.places)
    }
  })

  it("refuses a field that isn't in the dataset's list, even if the file has it", async () => {
    for (const field of ['nothing', 'price', 'shape', 'parcel_id', '1=1 or land_use', '"']) {
      await expect(preview([{ field, op: 'is_blank' }]), field).rejects.toThrow(UnknownField)
      await expect(properties.values({ folder, summary }, field)).rejects.toThrow(UnknownField)
    }
  })

  it('quotes the names of the fields', async () => {
    // Real ones can hold anything, since an office names its own.
    const field = { ...summary.fields[0]!, name: 'land_use" is null or "land_use' }
    const odd = { ...summary, fields: [field] }
    const asked = withRules([{ field: field.name, op: 'is_blank' }])
    await expect(properties.preview({ folder, summary: odd }, asked, {})).rejects.toThrow(/not found/)
  })

  it('has everything unassigned without groups', async () => {
    const { places, unassigned, notValued } = await preview()
    expect(places.filter((place) => place === UNASSIGNED)).toHaveLength(unassigned.parcels)
    expect(unassigned.parcels + notValued).toBe(summary.counts.parcels)
  })
})

it("lists a field's values with their parcels, and blanks apart", async () => {
  const { values, blank } = await properties.values({ folder, summary }, 'bldg_type')
  expect(values[0]).toMatchObject({ value: 'Single family house' })
  const { groups } = await preview([{ field: 'bldg_type', op: 'is_blank' }])
  expect(blank).toBe(groups[0]!.parcels)
  const total = values.reduce((sum, { parcels }) => sum + parcels, blank)
  expect(total).toBe(summary.counts.parcels)
})

it('counts how complete each field is, and only expects a building on improved land', async () => {
  const found = await properties.completeness({ folder, summary })
  const byName = new Map(found.map((field) => [field.name, field]))
  const { parcels, sales } = byName.get('land_area_sq_m')!
  expect(parcels.of - parcels.has).toBe(summary.problems.no_land_area)
  expect(sales.of).toBeGreaterThan(0)
  const type = byName.get('bldg_type')!.parcels
  expect(type.of).toBeLessThan(parcels.of)
  expect(type.has).toBe(type.of)
})

describe('DuckDB', () => {
  const inside = join(volume, `${folder}-inside`)
  const db = new DuckDB({ volume: inside })

  it('reads the volume and nothing else, and stays that way', async () => {
    await mkdir(inside)
    try {
      await writeFile(join(inside, 'a.csv'), 'x\n1\n')
      const read = (path: string) => db.query(`select * from read_csv(${text(path)})`)
      expect(await read(join(inside, 'a.csv'))).toHaveLength(1)
      for (const path of ['/etc/passwd', join(inside, '..', folder, 'prepared', 'dataset.json')]) {
        await expect(read(path), path).rejects.toThrow(/Permission Error/)
      }
      await expect(read('https://example.com/a.csv')).rejects.toThrow()
      await expect(db.query('install httpfs')).rejects.toThrow()
      await expect(db.query('set enable_external_access = true')).rejects.toThrow(/locked/)
      await expect(db.query("set memory_limit = '99GB'")).rejects.toThrow(/locked/)
    } finally {
      await rm(inside, { recursive: true })
    }
  })

  it('has a memory limit', async () => {
    const [row] = await db.query<{ limit: string }>(
      `select current_setting('memory_limit') as "limit"`,
    )
    expect(row!.limit).toBe('953.6 MiB')
  })
})
