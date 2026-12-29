/** The backend's API, and the one cache of its answers. */
import type { AppRouter } from '@model-runner/backend/api'
import { MutationCache, QueryCache, QueryClient, type QueryFilters } from '@tanstack/react-query'
import { createTRPCClient, httpBatchLink, TRPCClientError } from '@trpc/client'
import { createTRPCOptionsProxy } from '@trpc/tanstack-react-query'
import { goToSignIn } from './signIn.ts'

/** The HTTP status of the API's answer, if it gave one. */
export function statusOf(error: unknown): number | undefined {
  if (!(error instanceof TRPCClientError)) return undefined
  return (error as TRPCClientError<AppRouter>).data?.httpStatus
}

export function createApi(onSignedOut: () => unknown = goToSignIn) {
  const onError = (error: unknown) => {
    if (statusOf(error) === 401) onSignedOut()
  }
  const queryClient = new QueryClient({
    queryCache: new QueryCache({ onError }),
    mutationCache: new MutationCache({ onError }),
    defaultOptions: {
      queries: {
        staleTime: 30_000,
        // Trying again can fix a lost connection, but not an answer that says no.
        retry: (failures, error) => {
          const status = statusOf(error)
          return (status === undefined || status >= 500) && failures < 2
        },
      },
    },
  })
  const client = createTRPCClient<AppRouter>({ links: [httpBatchLink({ url: '/api/trpc' })] })
  return { queryClient, trpc: createTRPCOptionsProxy<AppRouter>({ client, queryClient }) }
}
export type Api = ReturnType<typeof createApi>

/**
 * Loads what's on the page again after a change. A query that's still loading for the
 * first time is asked again too: its answer may be from before the change, and
 * invalidating it alone would keep that answer.
 */
export async function askAgain(queryClient: QueryClient, filters: QueryFilters): Promise<void> {
  await queryClient.cancelQueries(filters)
  await queryClient.invalidateQueries(filters)
}

export async function signOut(): Promise<void> {
  const response = await fetch('/api/auth/logout', { method: 'POST' })
  if (!response.ok) throw new Error("You couldn't be signed out. Try again.")
  // Leaves nothing of theirs on the page.
  window.location.assign('/')
}
