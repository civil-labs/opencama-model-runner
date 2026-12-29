/** Sending someone to sign in, and back to the page they were on. */

const KEY = 'model-runner:signing-in'
const SOON_MS = 10_000

export interface Page {
  location: Pick<Location, 'pathname' | 'search' | 'hash' | 'assign'>
  sessionStorage: Pick<Storage, 'getItem' | 'setItem'>
}

/**
 * Returns false if they've only just come back from signing in. Then the session
 * isn't being kept, and going again would never end.
 */
export function goToSignIn(page: Page = window, now = Date.now()): boolean {
  const last = Number(page.sessionStorage.getItem(KEY))
  if (now - last < SOON_MS) return going
  going = true
  page.sessionStorage.setItem(KEY, String(now))
  const { pathname, search, hash } = page.location
  page.location.assign(`/api/auth/login?return_to=${encodeURIComponent(pathname + search + hash)}`)
  return true
}
// Several requests can find the session gone before the page has left.
let going = false
