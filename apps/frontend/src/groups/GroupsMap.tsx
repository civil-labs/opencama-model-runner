import { NOT_VALUED, UNASSIGNED } from '@model-runner/contracts'
import * as stylex from '@stylexjs/stylex'
import { useQuery } from '@tanstack/react-query'
import { useRouteContext } from '@tanstack/react-router'
import { lazy, Suspense, useMemo, useState } from 'react'
import { ErrorAlert } from '../components/ErrorAlert.tsx'
import { NO_COLOR } from '../map/style.ts'
import { useProject } from '../projects/editor.ts'
import { colors, spacing } from '../theme/tokens.stylex.ts'
import { fieldLabel, shownValue } from './labels.ts'
import type { Preview } from './usePreview.ts'

// It's most of the app's size, and only some steps need it.
const ParcelMap = lazy(async () => ({ default: (await import('../map/ParcelMap.tsx')).ParcelMap }))

const NOT_VALUED_COLOR = '#4b5563'

const styles = stylex.create({
  map: { position: 'relative', flexGrow: 1, minHeight: 0 },
  parcel: {
    flexShrink: 0,
    maxHeight: '35%',
    overflowY: 'auto',
    padding: spacing.small,
    borderTopWidth: 1,
    borderTopStyle: 'solid',
    borderTopColor: colors.border,
    fontSize: '0.875rem',
  },
  values: {
    display: 'grid',
    gridTemplateColumns: 'max-content 1fr',
    columnGap: spacing.medium,
    margin: 0,
  },
  value: { margin: 0 },
})

export function GroupsMap({ preview }: { preview: Preview | undefined }) {
  const { trpc } = useRouteContext({ from: '__root__' })
  const datasetId = useProject().project.dataset.id
  const about = useQuery(trpc.about.queryOptions())
  const { data, error } = useQuery(
    trpc.properties.map.queryOptions({ datasetId }, { staleTime: Infinity }),
  )
  const [selected, setSelected] = useState<string | null>(null)
  const parcel = useQuery(
    trpc.properties.parcel.queryOptions(
      { datasetId, parcelId: selected ?? '' },
      { enabled: selected !== null, staleTime: Infinity },
    ),
  )

  const parcelColors = useMemo(() => {
    const byParcel = new Map<string, string>()
    if (!preview || !data) return byParcel
    preview.places.forEach((place, i) => {
      const color = place === NOT_VALUED ? NOT_VALUED_COLOR : preview.groups[place]?.color
      if (color) byParcel.set(data.parcelIds[i]!, color)
    })
    return byParcel
  }, [preview, data])

  if (error) return <ErrorAlert error={error} />
  if (!data || !about.data) return <p>Loading the map…</p>
  if (!data.bounds) return <p>No parcel in this dataset has a shape, so there is no map.</p>
  const legend = preview && [
    ...preview.groups.map(({ name, color, parcels }) => ({ label: name, color, count: parcels })),
    { label: 'Unassigned', color: NO_COLOR, count: preview.unassigned.parcels },
    { label: 'No building size', color: NOT_VALUED_COLOR, count: preview.notValued },
  ]
  const place = selected === null ? undefined : preview?.places[data.parcelIds.indexOf(selected)]
  return (
    <>
      <div {...stylex.props(styles.map)}>
        <Suspense fallback={<p>Loading the map…</p>}>
          <ParcelMap
            tilesUrl={`/api/tiles/${datasetId}/{z}/{x}/{y}`}
            basemapStyleUrl={about.data.basemapStyleUrl}
            bounds={data.bounds}
            colors={parcelColors}
            {...(legend && { legend })}
            selected={selected}
            selectedBox={parcel.data?.box ?? undefined}
            onSelect={setSelected}
          />
        </Suspense>
      </div>
      {parcel.error && <ErrorAlert error={parcel.error} />}
      {parcel.data && (
        <Parcel parcel={parcel.data} group={place === undefined ? '' : placeName(place, preview)} />
      )}
    </>
  )
}

function placeName(place: number, preview: Preview | undefined): string {
  if (place === UNASSIGNED) return 'Unassigned'
  if (place === NOT_VALUED) return 'None: nobody knows the size of its building'
  return preview?.groups[place]?.name ?? ''
}

interface ParcelProps {
  group: string
  parcel: {
    address: string | null
    values: { field: string; value: string | number | boolean }[]
  }
}

function Parcel({ parcel, group }: ParcelProps) {
  const { project, settings } = useProject()
  const fields = new Map(project.dataset.summary.fields.map((field) => [field.name, field]))
  return (
    <section aria-label="Chosen parcel" {...stylex.props(styles.parcel)}>
      <strong>{parcel.address ?? 'No address'}</strong>
      <dl {...stylex.props(styles.values)}>
        <dt>Group</dt>
        <dd {...stylex.props(styles.value)}>{group}</dd>
        {parcel.values.map(({ field: name, value }) => {
          const field = fields.get(name)!
          return [
            <dt key={name}>{fieldLabel(field, settings.units)}</dt>,
            <dd key={`${name} value`} {...stylex.props(styles.value)}>
              {shownValue(field, value, settings.units)}
            </dd>,
          ]
        })}
      </dl>
    </section>
  )
}
