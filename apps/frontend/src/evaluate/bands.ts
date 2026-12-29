/** Ratios of value to price, in bands around 1. The middle one is the IAAO's range. */
export const BANDS = [
  { label: 'Under 0.80: valued too low', below: 0.8, color: '#1b64be' },
  { label: '0.80 to 0.90', below: 0.9, color: '#84b9f3' },
  { label: '0.90 to 1.10', below: 1.1, color: '#efefef' },
  { label: '1.10 to 1.20', below: 1.2, color: '#f0a3a0' },
  { label: 'Over 1.20: valued too high', below: Infinity, color: '#c5302f' },
] as const

// 1.10 itself is still in the middle.
export const bandOf = (ratio: number) =>
  BANDS.find(({ below }) => (below === 1.1 ? ratio <= below : ratio < below)) ?? BANDS[4]
