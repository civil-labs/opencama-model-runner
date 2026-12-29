import { describe, expect, it } from 'vitest'
import type { DatasetField } from '../datasets/summary.ts'
import { problemWith } from '../projects/settings.ts'
import { exampleSettings, exampleSummary } from '../test/rows.ts'
import { choicesProblem, fitsLinear, usualVariables, variablesOf } from './variables.ts'

const extra = (label: string, type: DatasetField['type'] = 'number'): DatasetField => ({
  name: `parcel_x_${label.toLowerCase().replaceAll(' ', '_')}`,
  label,
  type,
  building: false,
  area: false,
})
const [group] = exampleSettings.groups
const names = (label: string, type?: DatasetField['type']) =>
  variablesOf({ ...exampleSummary, fields: [extra(label, type)] }, { neighborhoods: null }).length

describe('what models can learn from', () => {
  it.each(['Assessed value', 'assessedValue', 'last_sale_price', 'Appraised', 'SalePrice'])(
    "leaves out an office's own number called %s",
    (label) => expect(names(label)).toBe(0),
  )
  it.each(['Frontage', 'Salesroom area', 'Evaluation zone'])('keeps one called %s', (label) =>
    expect(names(label)).toBe(1),
  )
  it('keeps a text about assessment, such as an area', () =>
    expect(names('Assessment area', 'text')).toBe(1))

  it.each(['price', 'existing_value', 'existing_land_value', 'parcel_x_assessed_value', 'nothing'])(
    'refuses to save %s, in either list',
    (name) => {
      const summary = {
        ...exampleSummary,
        fields: [...exampleSummary.fields, extra('Assessed value')],
      }
      for (const list of ['linear_variables', 'ml_variables']) {
        const settings = { ...exampleSettings, groups: [{ ...group!, [list]: [name] }] }
        expect(problemWith(settings, summary)).toContain(`"${name}"`)
      }
    },
  )

  it('has neighborhoods only when the project uses them', () => {
    const has = (settings: Pick<typeof exampleSettings, 'neighborhoods'>) =>
      variablesOf(exampleSummary, settings).some(({ name }) => name === 'neighborhood')
    expect(has({ neighborhoods: null })).toBe(false)
    const [definition] = exampleSummary.neighborhood_definitions
    expect(has({ neighborhoods: { source: 'legal', definition_id: definition!.id } })).toBe(true)
  })
})

const filled = { has: 9, of: 10, values: 3, blankSales: 0 }
it('keeps numbers with blanks out of linear models, but not texts', () => {
  expect(fitsLinear({ type: 'number' }, filled)).toBe(false)
  expect(fitsLinear({ type: 'number' }, { ...filled, has: 10 })).toBe(true)
  expect(fitsLinear({ type: 'number' }, { ...filled, has: 10, blankSales: 1 })).toBe(false)
  expect(fitsLinear({ type: 'text' }, filled)).toBe(true)
})

it('uses the better of two fields that say the same', () => {
  const field = (name: string, type: 'number' | 'text', has: number) => ({
    ...extra(name, type),
    ...filled,
    name,
    column: name,
    has,
  })
  const both = [field('bldg_quality_num', 'number', 4), field('bldg_quality', 'text', 9)]
  expect(usualVariables(both)).toEqual({ linear: ['bldg_quality'], ml: ['bldg_quality'] })
  const same = both.map((v) => ({ ...v, values: 1 }))
  expect(usualVariables(same)).toEqual({ linear: [], ml: [] })
})

it('needs a list for each kind of model', () => {
  const lists = { linear_variables: ['a'], ml_variables: ['b'] }
  const problem = (changes: object, available = ['a', 'b']) =>
    choicesProblem({ ...group!, ...lists, engines: ['mra', 'lightgbm'], ...changes }, new Set(available))
  expect(problem({})).toBeNull()
  expect(problem({ linear_variables: [] })).toContain('linear models')
  expect(problem({ linear_variables: [], engines: ['lightgbm'] })).toBeNull()
  expect(problem({ ml_variables: [] })).toContain('machine-learning')
  expect(problem({ engines: [] })).toContain('at least one model')
  // Neighborhoods were turned off, and nothing else was chosen.
  expect(problem({}, ['a'])).toContain('machine-learning')
})
