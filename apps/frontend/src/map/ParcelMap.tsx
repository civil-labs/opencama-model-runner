/** Parcels on a basemap, colored by parcel ID. Adapted from Record Keeper's map. */
import 'maplibre-gl/dist/maplibre-gl.css'
import { PARCEL_LAYER } from '@model-runner/contracts'
import * as stylex from '@stylexjs/stylex'
import { Map as MapLibreMap, setWorkerUrl, type ErrorEvent } from 'maplibre-gl'
import workerUrl from 'maplibre-gl/dist/maplibre-gl-worker.mjs?url'
import { useEffect, useRef, useState } from 'react'
import { ErrorAlert } from '../components/ErrorAlert.tsx'
import { goToSignIn } from '../signIn.ts'
import { boxCenter, maxBoundsFor, selectionZoom, type Bounds } from './bounds.ts'
import { colorChanges, type ParcelColors } from './colors.ts'
import { Legend, type LegendEntry } from './Legend.tsx'
import {
  CLICKABLE,
  EMPTY_STYLE,
  PARCEL_SOURCE,
  parcelLayers,
  parcelSource,
  SELECTED,
  selectedFilter,
} from './style.ts'

// MapLibre looks for its worker beside its own module, which a bundle doesn't have.
// This is the file that Vite makes. It comes from the app itself, so the content
// security policy allows it.
setWorkerUrl(workerUrl)

const PADDING = { everything: 24, parcel: 48 }

const styles = stylex.create({
  // Fills its container, which needs a size and a position.
  map: { position: 'absolute', inset: 0 },
})

interface Props {
  /** A path on this site, with {z}, {x} and {y}. */
  tilesUrl: string
  basemapStyleUrl: string
  /** Everything there is to see. */
  bounds: Bounds
  /** Make a new one to change the colors. The shapes aren't loaded again. */
  colors: ParcelColors
  legend?: readonly LegendEntry[]
  selected: string | null
  /** Where the chosen parcel is, once that's known. The map goes there. */
  selectedBox?: Bounds | undefined
  onSelect: (parcelId: string) => void
}

export function ParcelMap(props: Props) {
  const { tilesUrl, basemapStyleUrl, bounds, colors, legend, selected, selectedBox } = props
  const container = useRef<HTMLDivElement>(null)
  const [error, setError] = useState<unknown>(null)
  // Set once the parcel layers are there.
  const [ready, setReady] = useState<MapLibreMap | null>(null)

  // The map is made once. Its handlers read the latest props here.
  const latest = useRef(props)
  useEffect(() => {
    latest.current = props
  })

  const [west, south, east, north] = bounds
  useEffect(() => {
    if (!container.current) return
    const box: Bounds = [west, south, east, north]
    let map: MapLibreMap
    try {
      map = new MapLibreMap({
        container: container.current,
        style: basemapStyleUrl,
        bounds: box,
        fitBoundsOptions: { padding: PADDING.everything },
      })
    } catch (caught) {
      // No WebGL, for example. The rest of the page still works.
      // eslint-disable-next-line react-hooks/set-state-in-effect
      setError(caught)
      return
    }
    map.once('load', () => {
      map.setMaxBounds(maxBoundsFor(box, map.getBounds().toArray().flat() as Bounds))
    })

    map.on('click', (event) => {
      const [feature] = map.queryRenderedFeatures(event.point, {
        layers: CLICKABLE.filter((id) => map.getLayer(id)),
      })
      if (typeof feature?.id === 'string') latest.current.onSelect(feature.id)
    })
    for (const layer of CLICKABLE) {
      map.on('mouseenter', layer, () => (map.getCanvas().style.cursor = 'pointer'))
      map.on('mouseleave', layer, () => (map.getCanvas().style.cursor = ''))
    }

    let styleLoaded = false
    map.on('style.load', () => {
      styleLoaded = true
      // MapLibre asks for tiles in its worker, where a path alone means nothing.
      const absolute = `${window.location.origin}${tilesUrl}`
      map.addSource(PARCEL_SOURCE, parcelSource(absolute))
      for (const layer of parcelLayers(latest.current.selected)) map.addLayer(layer)
      setReady(map)
    })
    map.on('error', (event) => {
      // Until a style has loaded, it's the basemap that failed. Parcels can do without.
      if (!styleLoaded) {
        styleLoaded = true
        console.warn('The basemap could not be loaded', event.error)
        map.setStyle(EMPTY_STYLE)
      } else if (sourceOf(event) === PARCEL_SOURCE && statusOf(event) === 401) {
        goToSignIn()
      }
    })
    return () => {
      setReady(null)
      map.remove()
    }
  }, [tilesUrl, basemapStyleUrl, west, south, east, north])

  // What the map has now, so that only the differences are sent to it.
  const shown = useRef<{ map: MapLibreMap | null; colors: ParcelColors }>({
    map: null,
    colors: new Map(),
  })
  useEffect(() => {
    if (!ready) return
    const from = shown.current.map === ready ? shown.current.colors : new Map<string, string>()
    const { set, clear } = colorChanges(from, colors)
    const feature = (id: string) => ({ source: PARCEL_SOURCE, sourceLayer: PARCEL_LAYER, id })
    for (const [id, color] of set) ready.setFeatureState(feature(id), { color })
    for (const id of clear) ready.removeFeatureState(feature(id), 'color')
    shown.current = { map: ready, colors }
  }, [ready, colors])

  useEffect(() => {
    if (!ready) return
    for (const layer of SELECTED) ready.setFilter(layer, selectedFilter(layer, selected))
  }, [ready, selected])

  useEffect(() => {
    if (!ready || !selectedBox) return
    const fit = ready.cameraForBounds(selectedBox, { padding: PADDING.parcel })
    ready.easeTo({
      center: boxCenter(selectedBox),
      zoom: selectionZoom(fit?.zoom ?? ready.getMaxZoom(), ready.getZoom()),
    })
  }, [ready, selectedBox])

  return (
    <>
      <div ref={container} {...stylex.props(styles.map)} />
      {legend && legend.length > 0 && <Legend entries={legend} />}
      {error !== null && <ErrorAlert error={error} />}
    </>
  )
}

/** MapLibre sets these on its errors, but doesn't type them. */
function statusOf(event: ErrorEvent): unknown {
  return (event.error as { status?: unknown }).status
}
function sourceOf(event: ErrorEvent): unknown {
  return (event as { sourceId?: unknown }).sourceId
}
