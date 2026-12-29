import { NOT_VALUED, UNASSIGNED } from '@model-runner/contracts'
import * as stylex from '@stylexjs/stylex'
import { useMemo, useState } from 'react'
import { ErrorAlert } from '../components/ErrorAlert.tsx'
import { ProjectMap, useParcel, useParcels } from '../map/ProjectMap.tsx'
import { NO_COLOR } from '../map/style.ts'
import { useProject } from '../projects/editor.ts'
import { colors, spacing } from '../theme/tokens.stylex.ts'
import { fieldLabel, shownValue } from './labels.ts'
import type { Preview } from './usePreview.ts'

const NOT_VALUED_COLOR = '#4b5563'

const styles = stylex.create({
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
