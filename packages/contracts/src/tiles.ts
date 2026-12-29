/** What the backend's map tiles hold, which the frontend's map relies on. */

/** The one layer inside each tile. */
export const PARCEL_LAYER = 'parcels'
/**
 * Tiles have outlines from here. Further out, and where a shape is too small to see,
 * they have a point.
 */
export const OUTLINES_FROM_ZOOM = 14
/** Closer in than this, the map stretches the last tiles. */
export const TILES_TO_ZOOM = 16
