/** A day somewhere, such as "Jan 1, 2026". */
export function day(time: string, timeZone?: string): string {
  return new Date(time).toLocaleDateString(undefined, {
    dateStyle: 'medium',
    ...(timeZone && { timeZone }),
  })
}

export const count = (n: number) => n.toLocaleString()

/** Never rounds up to all, or down to none. */
export function percent(part: number, whole: number): string {
  if (whole === 0) return '–'
  const exact = (100 * part) / whole
  if (exact > 0 && exact < 1) return '<1%'
  if (exact > 99 && exact < 100) return '>99%'
  return `${Math.round(exact)}%`
}
