/** Values in five bands with about as many parcels in each, for the map. */

/** One hue from light to dark. The dataviz checks for an ordered ramp pass on it. */
const RAMP = ['#84b9f3', '#519ced', '#257de0', '#1b64be', '#0f4a96'] as const

export interface Band {
  label: string
  color: string
  /** The first value that's too high for it. */
  below: number
}

/** Round enough to read, such as 123,000. */
const rounded = (value: number) => Number(value.toPrecision(3))

export function valueBands(values: readonly number[], show: (value: number) => string): Band[] {
  if (values.length === 0) return []
  const sorted = [...values].sort((a, b) => a - b)
  const [least, most] = [sorted[0]!, sorted.at(-1)!]
  const cuts = RAMP.slice(1)
    .map((_, i) => rounded(sorted[Math.floor(((i + 1) * sorted.length) / RAMP.length)]!))
    // When many parcels share a value, some bands would have nothing in them.
    .filter((cut, i, all) => cut > least && cut <= most && cut !== all[i - 1])
  return [...cuts, Infinity].map((below, i) => {
    const from = cuts[i - 1]
    const label =
      from === undefined
        ? below === Infinity
          ? show(least)
          : `Under ${show(below)}`
        : below === Infinity
          ? `${show(from)} or more`
          : `${show(from)} to ${show(below)}`
    return { label, below, color: RAMP[i]! }
  })
}

export const bandFor = (bands: readonly Band[], value: number) =>
  bands.find(({ below }) => value < below)!
