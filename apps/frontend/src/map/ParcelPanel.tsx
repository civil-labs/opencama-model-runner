/** What's known about the parcel that was clicked, under the map. */
import * as stylex from '@stylexjs/stylex'
import type { ReactNode } from 'react'
import { fieldLabel, shownValue } from '../groups/labels.ts'
import { useProject } from '../projects/editor.ts'
import { colors, spacing } from '../theme/tokens.stylex.ts'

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

interface Props {
  parcel: {
    address: string | null
    values: { field: string; value: string | number | boolean }[]
  }
  /** Goes above its characteristics: what each thing is called, and what it is. */
  about: readonly (readonly [name: string, value: string])[]
  children?: ReactNode
}

export function ParcelPanel({ parcel, about, children }: Props) {
  const { project, settings } = useProject()
  const fields = new Map(project.dataset.summary.fields.map((field) => [field.name, field]))
  const characteristics = parcel.values.map(({ field: name, value }) => {
    const field = fields.get(name)!
    return [fieldLabel(field, settings.units), shownValue(field, value, settings.units)] as const
  })
  return (
    <section aria-label="Chosen parcel" {...stylex.props(styles.parcel)}>
      <strong>{parcel.address ?? 'No address'}</strong>
      <List entries={about} />
      {children}
      <List entries={characteristics} />
    </section>
  )
}

function List({ entries }: { entries: Props['about'] }) {
  return (
    <dl {...stylex.props(styles.values)}>
      {entries.map(([name, value]) => [
        <dt key={name}>{name}</dt>,
        <dd key={`${name} value`} {...stylex.props(styles.value)}>
          {value}
        </dd>,
      ])}
    </dl>
  )
}
