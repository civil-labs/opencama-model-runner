import { NOT_VALUED, UNASSIGNED } from '@model-runner/contracts'
import { useMemo, useState } from 'react'
import { ErrorAlert } from '../components/ErrorAlert.tsx'
import { ParcelPanel } from '../map/ParcelPanel.tsx'
import { ProjectMap, useParcel, useParcels } from '../map/ProjectMap.tsx'
import { NO_COLOR } from '../map/style.ts'
import type { Preview } from './usePreview.ts'

const NOT_VALUED_COLOR = '#4b5563'

export function GroupsMap({ preview }: { preview: Preview | undefined }) {
  const { data } = useParcels()
  const [selected, setSelected] = useState<string | null>(null)
  const parcel = useParcel(selected)

  const parcelColors = useMemo(() => {
    const byParcel = new Map<string, string>()
    if (!preview || !data) return byParcel
    preview.places.forEach((place, i) => {
      const color = place === NOT_VALUED ? NOT_VALUED_COLOR : preview.groups[place]?.color
      if (color) byParcel.set(data.parcelIds[i]!, color)
    })
    return byParcel
  }, [preview, data])

  const legend = preview && [
    ...preview.groups.map(({ name, color, parcels }) => ({ label: name, color, count: parcels })),
    { label: 'Unassigned', color: NO_COLOR, count: preview.unassigned.parcels },
    { label: 'No building size', color: NOT_VALUED_COLOR, count: preview.notValued },
  ]
  const place = selected === null ? undefined : preview?.places[data!.parcelIds.indexOf(selected)]
  return (
    <>
      <ProjectMap
        colors={parcelColors}
        legend={legend}
        selected={selected}
        onSelect={setSelected}
      />
      {parcel.error && <ErrorAlert error={parcel.error} />}
      {parcel.data && (
        <ParcelPanel
          parcel={parcel.data}
          about={[['Group', place === undefined ? '' : placeName(place, preview)]]}
        />
      )}
    </>
  )
}

function placeName(place: number, preview: Preview | undefined): string {
  if (place === UNASSIGNED) return 'Unassigned'
  if (place === NOT_VALUED) return 'None: nobody knows the size of its building'
  return preview?.groups[place]?.name ?? ''
}
