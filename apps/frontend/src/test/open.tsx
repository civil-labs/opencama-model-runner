import { QueryClientProvider } from '@tanstack/react-query'
import { createMemoryHistory, RouterProvider } from '@tanstack/react-router'
import { render } from '@testing-library/react'
import { vi } from 'vitest'
import { createApi } from '../api.ts'
import { createAppRouter } from '../router.tsx'

/** Opens a page of the app. */
export function open(path: string) {
  const onSignedOut = vi.fn()
  const api = createApi(onSignedOut)
  const router = createAppRouter(api, createMemoryHistory({ initialEntries: [path] }))
  render(
    <QueryClientProvider client={api.queryClient}>
      <RouterProvider router={router} />
    </QueryClientProvider>,
  )
  return { onSignedOut, router }
}
