import { expect, it } from 'vitest'
import { suggestGroups } from './suggest.ts'

it('sorts values by the words in them, specific kinds first', () => {
  const groups = suggestGroups(
    new Map([
      ['land_use', ['Vacant residential land', 'RES CONDOMINIUM', 'Common area', 'Windmill site']],
      ['bldg_type', ['Duplex', 'Single family house', 'Retail store', 'Condo unit']],
    ]),
  )
  const values = groups.map(({ id, conditions }) => [
    id,
    conditions.flatMap((c) => ('values' in c ? c.values.map((v) => `${c.field}: ${String(v)}`) : [])),
  ])
  expect(values).toEqual([
    ['condos_townhomes', ['land_use: RES CONDOMINIUM', 'bldg_type: Condo unit']],
    ['small_multi_family', ['bldg_type: Duplex']],
    // "ind" is in the middle of "Windmill", so it doesn't count.
    ['commercial_industrial', ['bldg_type: Retail store']],
    ['public_exempt', ['land_use: Common area']],
    ['single_family', ['land_use: Vacant residential land', 'bldg_type: Single family house']],
  ])
  expect(new Set(groups.map(({ color }) => color)).size).toBe(groups.length)
})

it('suggests nothing without any words it knows', () => {
  expect(suggestGroups(new Map([['land_use', ['0100', 'Zyx']]]))).toEqual([])
})
