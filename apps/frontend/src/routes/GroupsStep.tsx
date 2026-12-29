import {
  groupColor,
  MIN_SALES_TO_MODEL,
  modelGroup,
  type ModelGroup,
} from '@model-runner/contracts'
import * as stylex from '@stylexjs/stylex'
import { useMutation, useQueryClient } from '@tanstack/react-query'
import { useRouteContext } from '@tanstack/react-router'
import { useEffect, useState } from 'react'
import { ErrorAlert } from '../components/ErrorAlert.tsx'
import { count } from '../format.ts'
import { CountsLine, GroupCard } from '../groups/GroupCard.tsx'
import { newCondition } from '../groups/conditions.ts'
import { GroupsMap } from '../groups/GroupsMap.tsx'
import { usePreview } from '../groups/usePreview.ts'
import { useProject, type DatasetField } from '../projects/editor.ts'
import { StepFrame } from '../projects/StepFrame.tsx'
import { colors, spacing } from '../theme/tokens.stylex.ts'

const styles = stylex.create({
  page: {
    display: 'grid',
    gridTemplateColumns: 'minmax(22rem, 2fr) 3fr',
    gap: spacing.medium,
    height: '100%',
  },
  step: { minWidth: 0, minHeight: 0, overflowY: 'auto', paddingInlineEnd: spacing.small },
  map: {
    display: 'flex',
    flexDirection: 'column',
    minWidth: 0,
    minHeight: 0,
    borderWidth: 1,
    borderStyle: 'solid',
    borderColor: colors.border,
  },
  list: { margin: 0, padding: 0, listStyle: 'none' },
  buttons: { display: 'flex', flexWrap: 'wrap', gap: spacing.small },
})

export function GroupsStep() {
  const { project, settings, edit, isSaved } = useProject()
  const { data: preview, isPlaceholderData, error } = usePreview()
  const { groups } = settings
  const setGroups = (change: (groups: ModelGroup[]) => ModelGroup[]) =>
    edit((s) => ({ ...s, groups: change(s.groups) }))

  // Groups added here, until someone uses their box: modeled once they have enough sales.
  const [undecided, setUndecided] = useState<ReadonlySet<string>>(new Set())
  const current = preview && !isPlaceholderData && isSaved ? preview : undefined
  useEffect(() => {
    if (!current) return
    const enough = new Map(
      current.groups.map(({ id, improvedSales }) => [id, improvedSales >= MIN_SALES_TO_MODEL]),
    )
    const settled = (group: ModelGroup): ModelGroup =>
      undecided.has(group.id) ? { ...group, modeled: enough.get(group.id) ?? false } : group
    if (groups.every((group) => settled(group).modeled === group.modeled)) return
    edit((s) => ({ ...s, groups: s.groups.map(settled) }))
  }, [current, undecided, groups, edit])

  const { fields } = project.dataset.summary
  const add = () => {
    const group = newGroup(groups, fields)
    setUndecided((ids) => new Set(ids).add(group.id))
    setGroups((all) => [...all, group])
  }
  const change = (id: string, changes: Partial<ModelGroup>) => {
    if ('modeled' in changes) setUndecided((ids) => new Set([...ids].filter((i) => i !== id)))
    setGroups((all) => all.map((group) => (group.id === id ? { ...group, ...changes } : group)))
  }
  const move = (index: number, by: number) =>
    setGroups((all) => all.toSpliced(index, 1).toSpliced(index + by, 0, all[index]!))

  return (
    <div {...stylex.props(styles.page)}>
      <div {...stylex.props(styles.step)}>
        <StepFrame step="groups">
          <p>A parcel goes in the first group that it matches, so the order matters.</p>
          <ol aria-label="Groups" {...stylex.props(styles.list)}>
            {groups.map((group, index) => (
              <GroupCard
                key={group.id}
                group={group}
                counts={preview?.groups.find(({ id }) => id === group.id)}
                onChange={(changes) => change(group.id, changes)}
                onRemove={() => setGroups((all) => all.filter(({ id }) => id !== group.id))}
                onUp={index > 0 ? () => move(index, -1) : undefined}
                onDown={index < groups.length - 1 ? () => move(index, 1) : undefined}
              />
            ))}
          </ol>
          <div {...stylex.props(styles.buttons)}>
            <button type="button" onClick={add}>
              Add group
            </button>
            <Suggest
              replaces={groups.length > 0}
              onSuggested={(suggested) => {
                setUndecided(new Set())
                setGroups(() => suggested)
              }}
            />
          </div>
          {error && <ErrorAlert error={error} />}
          {preview && (
            <>
              <h2>In no group</h2>
              <p>These parcels get no value.</p>
              <CountsLine counts={preview.unassigned} />
              {preview.notValued > 0 && (
                <p>
                  Parcels with a building of no recorded size, which get no value whatever their
                  group: {count(preview.notValued)}
                </p>
              )}
            </>
          )}
        </StepFrame>
      </div>
      <div {...stylex.props(styles.map)}>
        <GroupsMap preview={preview} />
      </div>
    </div>
  )
}

/** One that can't be saved until its rule has a value. */
export function newGroup(groups: ModelGroup[], fields: DatasetField[]): ModelGroup {
  let number = groups.length + 1
  while (groups.some(({ id }) => id === `group_${number}`)) number += 1
  return {
    ...modelGroup.parse({
      id: `group_${number}`,
      name: `Group ${number}`,
      color: groupColor(number - 1),
      conditions: [{ field: '', op: 'is_blank' }],
      modeled: false,
    }),
    conditions: [newCondition(fields[0]!)],
  }
}

function Suggest(props: { replaces: boolean; onSuggested: (groups: ModelGroup[]) => void }) {
  const { replaces, onSuggested } = props
  const { trpc } = useRouteContext({ from: '__root__' })
  const queryClient = useQueryClient()
  const projectId = useProject().project.id
  const suggest = useMutation({
    mutationFn: () => queryClient.fetchQuery(trpc.properties.suggestions.queryOptions({ projectId })),
    onSuccess: onSuggested,
  })
  return (
    <>
      <button
        type="button"
        disabled={suggest.isPending}
        onClick={() => {
          const sure = !replaces || window.confirm('Replace your groups with suggested ones?')
          if (sure) suggest.mutate()
        }}
      >
        Suggest groups
      </button>
      {suggest.data?.length === 0 && (
        <p role="alert">The land uses and building types here have no words to go by.</p>
      )}
      {suggest.error && <ErrorAlert error={suggest.error} />}
    </>
  )
}
