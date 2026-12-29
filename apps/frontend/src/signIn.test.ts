import { readFile } from 'node:fs/promises'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { OPENAVMKIT_COMMIT, sourceUrl } from './source.ts'

describe('going to sign in', () => {
  // Whether the page is already leaving is kept in the module.
  let goToSignIn: typeof import('./signIn.ts').goToSignIn
  beforeEach(async () => {
    vi.resetModules()
    ;({ goToSignIn } = await import('./signIn.ts'))
  })
  function page() {
    const saved = new Map<string, string>()
    const assign = vi.fn()
    return {
      assign,
      location: { pathname: '/projects/1/sales', search: '?tab=map', hash: '#x', assign },
      sessionStorage: {
        getItem: (key: string) => saved.get(key) ?? null,
        setItem: (key: string, value: string) => void saved.set(key, value),
      },
    }
  }

  it('comes back to the same page', () => {
    const at = page()
    expect(goToSignIn(at)).toBe(true)
    expect(at.assign).toHaveBeenCalledExactlyOnceWith(
      '/api/auth/login?return_to=%2Fprojects%2F1%2Fsales%3Ftab%3Dmap%23x',
    )
  })

  it('goes once, however many requests find the session gone', () => {
    const at = page()
    expect([goToSignIn(at), goToSignIn(at)]).toEqual([true, true])
    expect(at.assign).toHaveBeenCalledTimes(1)
  })

  it("doesn't go round for ever when the session isn't kept", async () => {
    const at = page()
    goToSignIn(at, 1_000_000)
    // The page loads again, after signing in.
    vi.resetModules()
    const { goToSignIn: again } = await import('./signIn.ts')
    expect(again(at, 1_003_000)).toBe(false)
    expect(at.assign).toHaveBeenCalledTimes(1)
    expect(again(at, 1_060_000)).toBe(true)
  })
})

describe('source links', () => {
  it("have the worker's openavmkit commit", async () => {
    const worker = await readFile('../worker/pyproject.toml', 'utf8')
    expect(/openavmkit = .*rev = "(\w+)"/.exec(worker)?.[1]).toBe(OPENAVMKIT_COMMIT)
  })

  it("have Model Runner's own commit, when it's known", () => {
    for (const commit of ['a'.repeat(40), 'b'.repeat(64)]) {
      expect(sourceUrl(`sha-${commit}`)).toMatch(new RegExp(`/tree/${commit}$`))
    }
    expect(sourceUrl('dev')).not.toContain('/tree/')
    expect(sourceUrl(undefined)).not.toContain('/tree/')
  })
})
