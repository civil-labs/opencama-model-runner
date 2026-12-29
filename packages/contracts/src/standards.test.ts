import { expect, it } from 'vitest'
import { categories, judge, STANDARDS } from './index.ts'

it('has a range for every category', () => {
  expect(Object.keys(STANDARDS)).toEqual([...categories])
})

it.each([
  ['median', 0.9, 'met'],
  ['median', 1.11, 'missed'],
  ['cod', 15, 'met'],
  // Too uniform is suspect too.
  ['cod', 4.9, 'missed'],
  ['cod', 15.1, 'missed'],
  ['prb', -0.05, 'met'],
  ['prb', 0.051, 'missed'],
] as const)('judges a residential %s of %s as %s', (figure, value, verdict) => {
  expect(judge(figure, value, { sales: 5, category: 'residential' })).toBe(verdict)
  expect(judge(figure, value, { sales: 4, category: 'residential' })).toBeNull()
})

it("uses the category's own range", () => {
  expect(judge('cod', 20, { sales: 9, category: 'commercial' })).toBe('met')
  expect(judge('cod', 12, { sales: 9, category: 'residential_homogeneous' })).toBe('missed')
})
