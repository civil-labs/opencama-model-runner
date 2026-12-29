/** What the backend and the page both need to know about model groups. */

/** With fewer usable improved sales than this, a group isn't modeled unless someone asks. */
export const MIN_SALES_TO_MODEL = 15

/** In a preview, what a parcel has instead of its group's place in the list. */
export const UNASSIGNED = -1
/** It has a building, and nobody knows how big, so it gets no value. */
export const NOT_VALUED = -2

/**
 * Colors for new groups, in turn. They're OAK box's: Copyright (c) 2026 Lars A. Doucet and
 * Oakbox contributors, MIT License.
 */
export const GROUP_COLORS = [
  '#6f9be0',
  '#e8955a',
  '#a77fd8',
  '#4fae86',
  '#d2b44a',
  '#d9677f',
  '#4bb3c4',
  '#8c6d4f',
  '#9bbf4a',
  '#c779c0',
] as const
export const groupColor = (index: number): string => GROUP_COLORS[index % GROUP_COLORS.length]!
