/** Makes a project of one's own from the open one, whoever owns it. */
import * as stylex from '@stylexjs/stylex'
import { useMutation, useQueryClient } from '@tanstack/react-query'
import { useNavigate, useRouteContext } from '@tanstack/react-router'
import { useState } from 'react'
import { ErrorAlert } from '../components/ErrorAlert.tsx'
import { spacing } from '../theme/tokens.stylex.ts'
import type { Project } from './editor.ts'

const NAME_LENGTH = 120

const styles = stylex.create({
  duplicate: { margin: spacing.medium },
  name: { boxSizing: 'border-box', width: '100%' },
})

export function Duplicate({ project, isSaved }: { project: Project; isSaved: boolean }) {
  const { trpc } = useRouteContext({ from: '__root__' })
  const queryClient = useQueryClient()
  const navigate = useNavigate()
  const [name, setName] = useState(`Copy of ${project.name}`.slice(0, NAME_LENGTH))
  const duplicate = useMutation(
    trpc.projects.duplicate.mutationOptions({
      onSuccess: async ({ id }) => {
        void queryClient.invalidateQueries(trpc.projects.list.queryFilter())
        await navigate({
          to: '/projects/$projectId/$step',
          params: { projectId: id, step: 'data' },
        })
      },
    }),
  )
  return (
    <details {...stylex.props(styles.duplicate)}>
      <summary>Duplicate</summary>
      <p>Makes a project of your own, with these settings and sale decisions. Runs stay here.</p>
      <form
        onSubmit={(event) => {
          event.preventDefault()
          duplicate.mutate({ from: project.id, name })
        }}
      >
        <label>
          Name{' '}
          <input
            required
            maxLength={NAME_LENGTH}
            value={name}
            onChange={({ target }) => setName(target.value)}
            {...stylex.props(styles.name)}
          />
        </label>
        <p>
          {/* The copy is of what's saved. */}
          <button type="submit" disabled={!isSaved || duplicate.isPending}>
            Make a copy
          </button>
        </p>
      </form>
      {duplicate.error && <ErrorAlert error={duplicate.error} />}
    </details>
  )
}
