/**
 * The parcel layers. Tiles hold shapes and IDs only. Colors are "feature state",
 * which MapLibre keeps by parcel ID, so new colors don't reload any tiles.
 */
import type {
  ExpressionSpecification,
  FilterSpecification,
  LayerSpecification,
  StyleSpecification,
  VectorSourceSpecification,
} from 'maplibre-gl'

export const PARCEL_SOURCE = 'parcels'
/** The layer inside each tile, and the property with the parcel's ID. */
export const PARCEL_LAYER = 'parcels'
export const PARCEL_ID = 'id'

/**
 * Tiles have outlines from here. Further out, and where a shape is too small to see,
 * they have a point.
 */
export const OUTLINES_FROM_ZOOM = 14
/** Closer in than this, MapLibre stretches the last tiles. */
export const TILES_TO_ZOOM = 16

/** What a parcel with no color of its own gets. */
export const NO_COLOR = '#9ca3af'
const LINE_COLOR = '#374151'
const SELECTED_COLOR = '#111827'

export function parcelSource(tilesUrl: string): VectorSourceSpecification {
  return { type: 'vector', tiles: [tilesUrl], maxzoom: TILES_TO_ZOOM, promoteId: PARCEL_ID }
}

/** Layers that a click counts on. */
export const CLICKABLE = ['parcels-fill', 'parcels-point'] as const
/** Layers that show only the chosen parcel. */
export const SELECTED = ['selected-line', 'selected-point'] as const

const isPoint: ExpressionSpecification = ['==', ['geometry-type'], 'Point']
const color: ExpressionSpecification = [
  'to-color',
  ['coalesce', ['feature-state', 'color'], NO_COLOR],
]

/** Matches the chosen parcel's shape or point, or nothing. */
export function selectedFilter(
  layer: (typeof SELECTED)[number],
  id: string | null,
): FilterSpecification {
  const chosen: ExpressionSpecification = ['==', ['get', PARCEL_ID], id ?? '']
  return ['all', layer === 'selected-point' ? isPoint : ['!', isPoint], chosen]
}

/** Bottom to top, above the basemap. */
export function parcelLayers(selected: string | null): LayerSpecification[] {
  const common = { source: PARCEL_SOURCE, 'source-layer': PARCEL_LAYER }
  const outline = { ...common, filter: ['!', isPoint] as FilterSpecification }
  const radius: ExpressionSpecification = ['interpolate', ['linear'], ['zoom'], 9, 1, 14, 3.5]
  return [
    {
      id: 'parcels-fill',
      type: 'fill',
      ...outline,
      paint: { 'fill-color': color, 'fill-opacity': 0.6 },
    },
    {
      id: 'parcels-line',
      type: 'line',
      ...outline,
      paint: { 'line-color': LINE_COLOR, 'line-width': 0.75 },
    },
    {
      id: 'parcels-point',
      type: 'circle',
      ...common,
      filter: isPoint,
      paint: { 'circle-color': color, 'circle-radius': radius },
    },
    {
      id: 'selected-line',
      type: 'line',
      ...common,
      filter: selectedFilter('selected-line', selected),
      paint: { 'line-color': SELECTED_COLOR, 'line-width': 4 },
    },
    {
      id: 'selected-point',
      type: 'circle',
      ...common,
      filter: selectedFilter('selected-point', selected),
      paint: {
        'circle-color': color,
        'circle-radius': 7,
        'circle-stroke-color': SELECTED_COLOR,
        'circle-stroke-width': 3,
      },
    },
  ]
}

/** For when the basemap can't be loaded: parcels still need a style to be in. */
export const EMPTY_STYLE: StyleSpecification = {
  version: 8,
  sources: {},
  layers: [{ id: 'background', type: 'background', paint: { 'background-color': '#f8f8f8' } }],
}
