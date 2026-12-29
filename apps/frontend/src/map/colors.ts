/** A color for each parcel, by parcel ID. A parcel that isn't in it is gray. */
export type ParcelColors = ReadonlyMap<string, string>

/** What to change on the map to go from one set of colors to the next. */
export function colorChanges(from: ParcelColors, to: ParcelColors) {
  const set = [...to].filter(([id, color]) => from.get(id) !== color)
  const clear = [...from.keys()].filter((id) => !to.has(id))
  return { set, clear }
}
