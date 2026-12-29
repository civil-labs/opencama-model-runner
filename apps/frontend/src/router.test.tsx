import { QueryClientProvider } from '@tanstack/react-query'
import { createMemoryHistory, RouterProvider } from '@tanstack/react-router'
import { fireEvent, render, screen, within } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { createApi } from './api.ts'
import { createAppRouter } from './router.tsx'

const PROJECT = '0b6b7b1e-0000-4000-8000-00000000abcd'

afterEach(() => vi.unstubAllGlobals())

/** Answers every call in a batch the same way. */
function answer(status: number, body: object) {
  const fetch = vi.fn((url: string | URL) => {
    const calls = new URL(url, 'http://localhost').pathname.split(',').length
    return Promise.resolve(Response.json(Array<object>(calls).fill(body), { status }))
  })
  vi.stubGlobal('fetch', fetch)
  return fetch
}
const about = (version = 'dev') =>
  answer(200, { result: { data: { version, basemapStyleUrl: 'https://tiles.example.com/s.json' } } })
const refuse = (httpStatus: number, message: string) =>
  answer(httpStatus, { error: { message, code: -32000, data: { httpStatus } } })

function open(path: string) {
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

describe('the pages', () => {
  it('start with projects', async () => {
    about()
    open('/')
    expect(await screen.findByRole('heading', { name: 'Projects' })).toBeDefined()
    expect(screen.getByText('There are no projects yet.')).toBeDefined()
  })

  it("open a project's first step, with all seven beside it", async () => {
    about()
    const { router } = open(`/projects/${PROJECT}`)
    expect(await screen.findByRole('heading', { name: 'Data' })).toBeDefined()
    expect(router.state.location.pathname).toBe(`/projects/${PROJECT}/data`)
    const steps = within(screen.getByRole('navigation', { name: 'Steps' }))
    expect(steps.getAllByRole('link').map((link) => link.textContent)).toEqual([
      'Data',
      'Model groups',
      'Sales',
      'Evaluate',
      'Variables',
      'Models',
      'Results',
    ])
    expect(steps.getByRole('link', { current: 'page' }).textContent).toBe('Data')
    fireEvent.click(steps.getByRole('link', { name: 'Sales' }))
    expect(await screen.findByRole('heading', { name: 'Sales' })).toBeDefined()
    expect(steps.getByRole('link', { current: 'page' }).textContent).toBe('Sales')
  })

  it.each(['/nothing', '/projects/not-an-id/data', `/projects/${PROJECT}/nothing`])(
    "say so when there isn't one at %s",
    async (path) => {
      about()
      open(path)
      expect(await screen.findByRole('heading', { name: 'Not found' })).toBeDefined()
    },
  )
})

describe('when the API says no', () => {
  it('goes to sign in, and shows nothing of the page', async () => {
    refuse(401, 'Sign in first.')
    const { onSignedOut } = open(`/projects/${PROJECT}/sales`)
    expect(await screen.findByRole('link', { name: 'Sign in' })).toBeDefined()
    expect(onSignedOut).toHaveBeenCalled()
    expect(screen.queryByRole('heading')).toBeNull()
  })

  it("shows the API's message, and tries again when asked", async () => {
    refuse(403, "civil-os doesn't let you do this.")
    const { onSignedOut } = open('/')
    expect((await screen.findByRole('alert')).textContent).toContain("doesn't let you")
    expect(onSignedOut).not.toHaveBeenCalled()
    about()
    fireEvent.click(screen.getByRole('button', { name: 'Try again' }))
    expect(await screen.findByRole('heading', { name: 'Projects' })).toBeDefined()
  })
})

describe('the footer', () => {
  it('links to the source of what is running', async () => {
    const commit = 'a'.repeat(40)
    about(`sha-${commit}`)
    open('/')
    await screen.findByRole('heading', { name: 'Projects' })
    const footer = within(screen.getByRole('contentinfo'))
    const link = footer.getByRole<HTMLAnchorElement>('link', { name: 'Model Runner' })
    expect(link.href).toContain(commit)
  })
})
