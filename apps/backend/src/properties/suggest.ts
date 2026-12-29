/**
 * Suggested model groups, from the words in land uses and building types.
 *
 * Adapted from OAK box (https://github.com/larsiusprime/oakbox), src/oakbox/groups.py:
 * Copyright (c) 2026 Lars A. Doucet and Oakbox contributors, MIT License. Its word lists
 * and their order are unchanged.
 */
import { groupColor, type ModelGroup } from '@model-runner/contracts'

/**
 * Specific kinds first and single-family last, so a duplex on residential land is small
 * multi-family. Each is a pattern matched at the start of a word, ignoring case.
 */
const KINDS: [string, string[]][] = [
  [
    'Condos & townhomes',
    ['condo', 'town', 'twnh', 'patio', 'row ?house', 'twin ?home', 'high ?rise', 'highrs', 'hi-rise'],
  ],
  [
    'Small multi-family',
    ['duplex', 'triplex', 'fourplex', 'quadplex', 'multi-family<', 'multi family<', '2-4'],
  ],
  ['Apartments', ['apart', 'apt']],
  ['Manufactured homes', ['mobile', 'manufactured', 'manuf']],
  [
    'Commercial & industrial',
    [
      ...['comm(?!on)', 'office', 'ind', 'retail', 'hotel', 'motel', 'warehouse', 'store'],
      ...['bed&b', 'bed & b', 'leased'],
    ],
  ],
  ['Agricultural', ['agri', 'farm', 'timber', 'forest', 'ranch', 'orchard']],
  [
    'Public & exempt',
    [
      ...['gov', 'institut', 'school', 'park', 'church', 'relig', 'exempt', 'cemetery', 'funeral'],
      ...['utility', 'railroad', 'common area', 'drainage', 'civic', 'airport', 'golf', 'rec/'],
    ],
  ],
  [
    'Single-family',
    ['sfr', 'single', 'residential', 'vacant', 'tiny house', 'one family', '1 family'],
  ],
]

/** What suggestions are made from. */
export const SUGGEST_FIELDS = ['land_use', 'bldg_type']

type Suggested = Pick<ModelGroup, 'id' | 'name' | 'color' | 'match' | 'conditions'>

export function suggestGroups(valuesByField: ReadonlyMap<string, readonly string[]>): Suggested[] {
  const taken = new Set<string>()
  const groups: Suggested[] = []
  for (const [name, words] of KINDS) {
    const kind = new RegExp(`(^|[^a-z])(${words.join('|')})`, 'i')
    const conditions: ModelGroup['conditions'] = []
    for (const [field, all] of valuesByField) {
      const key = (value: string) => `${field}\n${value}`
      const values = all.filter((value) => kind.test(value) && !taken.has(key(value))).sort()
      if (values.length === 0) continue
      for (const value of values) taken.add(key(value))
      conditions.push({ field, op: 'is_one_of', values })
    }
    if (conditions.length === 0) continue
    groups.push({
      id: name.toLowerCase().replace(/[^a-z0-9]+/g, '_'),
      name,
      color: groupColor(groups.length),
      match: 'any',
      conditions,
    })
  }
  return groups
}
