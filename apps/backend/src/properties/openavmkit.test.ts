/** The preview has to agree with openavmkit, which has the last word. It needs uv. */
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { basename, dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import {
  FEW_SALES_FOR_TIME_INDEX,
  modelGroup,
  NOT_VALUED,
  saleReasons,
  type Condition,
  type ProjectSettings,
  type SaleReason,
} from '@model-runner/contracts'
import { expect, inject, it } from 'vitest'
import { datasetSummary } from '../datasets/summary.ts'
import { newSettings } from '../projects/settings.ts'
import { python } from '../test/county.ts'
import type { SaleDecisions } from '../db/schema.ts'
import { DuckDB } from './duckdb.ts'
import { Properties } from './index.ts'

const county = inject('county')
const script = fileURLToPath(new URL('../../../worker/tests/tagged.py', import.meta.url))

interface Tagged {
  groups: Record<string, string>
  few_sales: number
  left_out: Partial<Record<SaleReason, number>>
  sales: { group: string; vacant: boolean; sales: number }[]
}

const group = (id: string, conditions: Condition[], match: 'all' | 'any' = 'all') =>
  modelGroup.parse({ id, name: id, color: '#336699', match, conditions })

const oneOf = (field: string, ...values: (string | boolean)[]): Condition => ({
  field,
  op: 'is_one_of',
  values,
})
const noneOf = (field: string, ...values: (string | boolean)[]): Condition => ({
  field,
  op: 'is_not_one_of',
  values,
})
const [atLeast, atMost] = (['at_least', 'at_most'] as const).map(
  (op) =>
    (field: string, value: number): Condition => ({ field, op, value }),
) as [(field: string, value: number) => Condition, (field: string, value: number) => Condition]

/** Between them, these use every kind of rule on every kind of field. */
const sets = {
  imperial: [
    group('no_area', [{ field: 'land_area_sq_m', op: 'is_blank' }]),
    group('old', [atMost('bldg_year_built', 1950)]),
    group('large', [atLeast('bldg_area_sq_m', 2500), noneOf('land_use', 'Retail')]),
    group('view', [oneOf('parcel_x_view', true)]),
    group('small_lot', [atMost('land_area_sq_m', 9000), oneOf('is_vacant', true)]),
    group('no_building', [{ field: 'bldg_type', op: 'is_blank' }]),
    group('roof', [oneOf('bldg_x_roof', 'shingle', "it's not there"), atLeast('bldg_rooms_bed', 3)]),
    group('either', [atLeast('bldg_count', 2), oneOf('land_use', 'Retail')], 'any'),
  ],
  metric: [
    group('blank_roof', [noneOf('bldg_x_roof', 'shingle'), noneOf('is_vacant', true)]),
    group('tiny', [atMost('bldg_area_sq_m', 120)]),
    group('one_building', [
      { field: 'bldg_units', op: 'is_not_blank' },
      atMost('bldg_count', 1),
      atLeast('land_area_sq_m', 700),
    ]),
    group('not_seen', [noneOf('parcel_x_view', true), oneOf('land_use_type', 'Residential')]),
  ],
}

it.concurrent.each(['imperial', 'metric'] as const)(
  'puts every parcel where openavmkit does, and counts the same sales (%s)',
  { timeout: 60_000 },
  async (units) => {
    const written = await readFile(join(county, 'prepared', 'dataset.json'), 'utf8')
    const summary = datasetSummary.parse(JSON.parse(written))
    const code = (name: string) => summary.transfer_codes.find((c) => c.name === name)!.id
    const start = newSettings(
      { legalAsOf: new Date(summary.legal_as_of), summary },
      'America/New_York',
    )
    const settings: ProjectSettings = {
      ...start,
      units,
      groups: sets[units],
      // Codes in one, and none in the other.
      sales:
        units === 'imperial'
          ? { ...start.sales, valid_codes: [code('Qualified')], invalid_codes: [code('Family')] }
          : start.sales,
    }

    const folder = await mkdtemp(join(tmpdir(), 'model-runner-tagged-'))
    try {
      const [input, choices, output] = ['settings.json', 'decisions.json', 'out.json'].map((name) =>
        join(folder, name),
      )
      await writeFile(input!, JSON.stringify(settings))
      // Keeping some sales and excluding others, whatever else is wrong with them.
      const sales = await new DuckDB({ volume: county }).query<{ id: string }>(
        `select distinct sale_id as id from read_parquet('${county}/prepared/sales.parquet') order by 1`,
      )
      const decisions: SaleDecisions = Object.fromEntries(
        sales.flatMap(({ id }, i) => (i % 3 ? [] : [[id, i % 2 ? 'exclude' : 'keep']])),
      )
      await writeFile(choices!, JSON.stringify(decisions))
      const properties = new Properties({ volume: dirname(county) })
      const dataset = { folder: basename(county), summary }
      const [preview, byStatus, ids] = await Promise.all([
        properties.preview(dataset, settings, decisions),
        properties.salesByStatus(dataset, settings, decisions, null),
        properties.parcelIds(dataset),
        python(script, join(county, 'prepared'), input!, choices!, output!),
      ])
      const theirs = JSON.parse(await readFile(output!, 'utf8')) as Tagged

      const mine = ids.flatMap((id, i) => {
        const place = preview.places[i]!
        // openavmkit is never given these.
        return place === NOT_VALUED ? [] : [[id, settings.groups[place]?.id ?? '']]
      })
      expect(Object.fromEntries(mine)).toEqual(theirs.groups)
      const counts = preview.groups.map(({ parcels }) => parcels)
      expect(Math.min(...counts), `every group needs a parcel: ${counts.join()}`).toBeGreaterThan(0)
      expect(preview.unassigned.parcels).toBeGreaterThan(0)

      const counted = [...preview.groups, preview.unassigned].flatMap((here, i) => {
        const id = settings.groups[i]?.id ?? ''
        const { improvedSales, vacantSales } = here
        return [
          { group: id, vacant: false, sales: improvedSales },
          { group: id, vacant: true, sales: vacantSales },
        ].filter((row) => row.sales > 0)
      })
      expect(counted).toHaveLength(theirs.sales.length)
      expect(counted).toEqual(expect.arrayContaining(theirs.sales))

      expect(theirs.few_sales).toBe(FEW_SALES_FOR_TIME_INDEX)
      const leftOut: Tagged['left_out'] = {}
      for (const { status, sales } of byStatus) {
        if (status === 'used' || status === 'no_group' || status === 'flagged') continue
        leftOut[status] = (leftOut[status] ?? 0) + sales
      }
      expect(leftOut).toEqual(theirs.left_out)
      const used = units === 'imperial' ? saleReasons : saleReasons.filter((r) => r !== 'code')
      expect(Object.keys(leftOut).sort(), 'every rule needs a sale').toEqual([...used].sort())
    } finally {
      await rm(folder, { recursive: true })
    }
  },
)
