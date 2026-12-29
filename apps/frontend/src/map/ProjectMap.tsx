/** The open project's parcels, in any colors. */
import * as stylex from '@stylexjs/stylex'
import { useQuery } from '@tanstack/react-query'
import { useRouteContext } from '@tanstack/react-router'
import { lazy, Suspense } from 'react'
import { ErrorAlert } from '../components/ErrorAlert.tsx'
import { useProject } from '../projects/editor.ts'
import type { ParcelColors } from './colors.ts'
import type { LegendEntry } from './Legend.tsx'

// It's most of the app's size, and only some steps need it.
const ParcelMap = lazy(async () => ({ default: (await import('./ParcelMap.tsx')).ParcelMap }))

const styles = stylex.create({
  map: { position: 'relative', flexGrow: 1, minHeight: 0 },
})

/** Where the parcels are, and their IDs in the order that lists about them follow. */
export function useParcels() {
  const { trpc } = useRouteContext({ from: '__root__' })
  const datasetId = useProject().project.dataset.id
  return useQuery(trpc.properties.map.queryOptions({ datasetId }, { staleTime: Infinity }))
}

/** One parcel's characteristics, or nothing for null. */
export function useParcel(parcelId: string | null) {
  const { trpc } = useRouteContext({ from: '__root__' })
  const datasetId = useProject().project.dataset.id
  return useQuery(
    trpc.properties.parcel.queryOptions(
      { datasetId, parcelId: parcelId ?? '' },
      { enabled: parcelId !== null, staleTime: Infinity },
    ),
  )
}

interface Props {
  /** Make a new one to change the colors. */
  colors: ParcelColors
  legend?: readonly LegendEntry[] | undefined
  selected: string | null
  onSelect: (parcelId: string) => void
}

export function ProjectMap({ colors, legend, selected, onSelect }: Props) {
  const { trpc } = useRouteContext({ from: '__root__' })
  const datasetId = useProject().project.dataset.id
  const about = useQuery(trpc.about.queryOptions())
  const { data, error } = useParcels()
  const parcel = useParcel(selected)
  if (error) return <ErrorAlert error={error} />
  if (!data || !about.data) return <p>Loading the map…</p>
  if (!data.bounds) return <p>No parcel in this dataset has a shape, so there is no map.</p>
  return (
    <div {...stylex.props(styles.map)}>
      <Suspense fallback={<p>Loading the map…</p>}>
        <ParcelMap
          tilesUrl={`/api/tiles/${datasetId}/{z}/{x}/{y}`}
          basemapStyleUrl={about.data.basemapStyleUrl}
          bounds={data.bounds}
          colors={colors}
          {...(legend && { legend })}
          selected={selected}
          selectedBox={parcel.data?.box ?? undefined}
          onSelect={onSelect}
        />
      </Suspense>
    </div>
  )
}
