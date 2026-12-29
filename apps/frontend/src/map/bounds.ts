// Where the map starts, and how it frames a parcel. Adapted from Record Keeper.

/** [west, south, east, north], in degrees. */
export type Bounds = [number, number, number, number]

/** How far in to go for a chosen parcel, unless it needs more room. */
export const PARCEL_ZOOM = 17

/** The smallest box containing both. */
export function unionBounds(a: Bounds, b: Bounds): Bounds {
  return [
    Math.min(a[0], b[0]),
    Math.min(a[1], b[1]),
    Math.max(a[2], b[2]),
    Math.max(a[3], b[3]),
  ]
}

/**
 * The map's maxBounds: the data's bounds together with the view that fits them,
 * extended on each side by half that view's width and height.
 *
 * MapLibre keeps the whole viewport inside maxBounds. Including the fitted view lets
 * everything be shown even when its shape differs from the pane's, and the margin
 * lets a parcel on the edge be centered. Clamped to the world.
 */
export function maxBoundsFor(bounds: Bounds, fittedView: Bounds): Bounds {
  const [west, south, east, north] = unionBounds(bounds, fittedView)
  const dx = (fittedView[2] - fittedView[0]) / 2
  const dy = (fittedView[3] - fittedView[1]) / 2
  return [
    Math.max(-180, west - dx),
    Math.max(-90, south - dy),
    Math.min(180, east + dx),
    Math.min(90, north + dy),
  ]
}

/** The middle of a box, as `[lon, lat]`. */
export function boxCenter(box: Bounds): [number, number] {
  return [(box[0] + box[2]) / 2, (box[1] + box[3]) / 2]
}

/**
 * The zoom for a chosen parcel. Up close, it stays the same. From further out, it goes
 * in to the parcel. A parcel too big for the view goes out until it fits.
 */
export function selectionZoom(fitZoom: number, currentZoom: number): number {
  return Math.min(fitZoom, Math.max(currentZoom, PARCEL_ZOOM))
}
