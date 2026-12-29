/** What a rule can ask of each type of field, in words. */
import type { Condition } from '@model-runner/contracts'
import type { DatasetField } from '../projects/editor.ts'

export type Op = Condition['op']

export const OPS: Record<DatasetField['type'], [Op, string][]> = {
  text: [
    ['is_one_of', 'is one of'],
    ['is_not_one_of', "isn't one of"],
    ['is_blank', 'is blank'],
    ['is_not_blank', "isn't blank"],
  ],
  number: [
    ['at_least', 'is at least'],
    ['at_most', 'is at most'],
    ['is_blank', 'is blank'],
    ['is_not_blank', "isn't blank"],
  ],
  boolean: [['is_one_of', 'is']],
}

/** The same rule with another test. It keeps the value, if that still makes sense. */
export function withOp(condition: Condition, op: Op): Condition {
  const { field } = condition
  switch (op) {
    case 'is_one_of':
    case 'is_not_one_of':
      return { field, op, values: 'values' in condition ? condition.values : [] }
    case 'at_least':
    case 'at_most':
      // Not a number yet, so it can't be saved until someone enters one.
      return { field, op, value: 'value' in condition ? condition.value : NaN }
    case 'is_blank':
    case 'is_not_blank':
      return { field, op }
  }
}

export function newCondition({ name, type }: DatasetField): Condition {
  if (type === 'boolean') return { field: name, op: 'is_one_of', values: [true] }
  return withOp({ field: name, op: 'is_blank' }, OPS[type][0]![0])
}
