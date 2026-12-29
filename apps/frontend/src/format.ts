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

/** A length of time, such as "1:05". */
export function elapsed(ms: number): string {
  const seconds = Math.max(0, Math.floor(ms / 1000))
  return `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, '0')}`
}

export const dollars = (amount: number) =>
  amount.toLocaleString(undefined, {
    style: 'currency',
    currency: 'USD',
    maximumFractionDigits: 0,
  })

/** A day and time here, such as "Jan 1, 2026, 3:05 PM". */
export const moment = (time: string) =>
  new Date(time).toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' })
