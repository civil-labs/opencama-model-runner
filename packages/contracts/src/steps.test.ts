import { expect, it } from 'vitest'
import { acceptedAfterChange } from './steps.ts'

it('clears the changed step and every one after it', () => {
  expect(acceptedAfterChange(['data', 'groups', 'sales', 'variables'], 'sales')).toEqual([
    'data',
    'groups',
  ])
})
