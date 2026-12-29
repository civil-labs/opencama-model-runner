/**
 * The ranges that values are judged against, by property category: the IAAO's, as its
 * Standard on Ratio Studies exposure draft (May 2026) sets them.
 *
 * Adapted from OAK box (https://github.com/larsiusprime/oakbox), src/oakbox/ratio.py:
 * Copyright (c) 2026 Lars A. Doucet and Oakbox contributors, MIT License. The names and
 * ranges are unchanged.
 */
import type { categories } from './project-settings.ts'

export type Category = (typeof categories)[number]
export type Range = readonly [low: number, high: number]

/** With fewer sales, figures are shown and not judged. */
export const MIN_SALES_TO_JUDGE = 5

const MEDIAN: Range = [0.9, 1.1]
const PRB: Range = [-0.05, 0.05]

export const STANDARDS: Record<Category, { name: string; cod: Range }> = {
  residential: { name: 'Residential improved', cod: [5, 15] },
  residential_homogeneous: { name: 'Residential, homogeneous (condos)', cod: [4, 10] },
  residential_rural: { name: 'Residential, rural or manufactured', cod: [10, 20] },
  apartments: { name: 'Multi-unit apartments', cod: [7, 20] },
  commercial: { name: 'Commercial, industrial, retail', cod: [10, 25] },
  vacant: { name: 'Vacant land', cod: [10, 20] },
  agricultural: { name: 'Agricultural land', cod: [10, 25] },
}

/** The price-related differential isn't here: the draft no longer judges by it. */
export type JudgedFigure = 'median' | 'cod' | 'prb'

export const rangeFor = (figure: JudgedFigure, category: Category): Range =>
  ({ median: MEDIAN, cod: STANDARDS[category].cod, prb: PRB })[figure]

export type Verdict = 'met' | 'missed'

/** Whether a figure is in its category's range, or null if there are too few sales to say. */
export function judge(
  figure: JudgedFigure,
  value: number,
  { sales, category }: { sales: number; category: Category },
): Verdict | null {
  if (sales < MIN_SALES_TO_JUDGE) return null
  const [low, high] = rangeFor(figure, category)
  return value >= low && value <= high ? 'met' : 'missed'
}
