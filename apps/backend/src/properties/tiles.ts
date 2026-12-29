/** Where map tiles are, in Web Mercator meters. */
import { OUTLINES_FROM_ZOOM, TILES_TO_ZOOM } from '@model-runner/contracts'

/** Half the width of the world. */
const EDGE = 20_037_508.342789244
/** A tile's own units across, and how far shapes go past its edge, so lines join up. */
export const TILE_UNITS = 4096
export const TILE_BUFFER = 64
/** MapLibre draws a tile this many pixels wide, or a little more. */
const PIXELS = 512
/** A shape smaller than this is drawn as a point. */
const SMALLEST_PIXELS = 3

export interface Tile {
  z: number
  x: number
  y: number
}

/** A tile's address, or null if there's no such tile. */
export function parseTile(z: string, x: string, y: string): Tile | null {
  const parts = [z, x, y]
  if (!parts.every((part) => /^\d{1,6}$/.test(part))) return null
  const tile = { z: Number(z), x: Number(x), y: Number(y) }
  const across = 2 ** tile.z
  return tile.z <= TILES_TO_ZOOM && tile.x < across && tile.y < across ? tile : null
}

export function tileArea({ z, x, y }: Tile) {
  const width = (2 * EDGE) / 2 ** z
  const west = x * width - EDGE
  const north = EDGE - y * width
  return {
    box: [west, north - width, west + width, north] as const,
    buffer: (width * TILE_BUFFER) / TILE_UNITS,
    smallest: z < OUTLINES_FROM_ZOOM ? Infinity : (width * SMALLEST_PIXELS) / PIXELS,
  }
}

/** Longitude and latitude, from Web Mercator meters. */
export function degrees(x: number, y: number): [number, number] {
  const latitude = Math.atan(Math.sinh((y / EDGE) * Math.PI))
  return [(x / EDGE) * 180, (latitude * 180) / Math.PI]
}
