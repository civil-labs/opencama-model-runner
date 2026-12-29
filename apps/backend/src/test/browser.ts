/** Just enough of a browser to sign in with: it keeps cookies and submits Dex's form. */
import type { testApp } from './app.ts'

type App = ReturnType<typeof testApp>['app']

export const APP_URL = 'http://localhost:4320'

export class Browser {
  readonly cookies = new Map<string, string>()
  readonly #app: App

  constructor(app: App) {
    this.#app = app
  }

  async request(path: string, init: RequestInit = {}): Promise<Response> {
    const headers = new Headers(init.headers)
    if (this.cookies.size > 0) {
      headers.set('cookie', [...this.cookies].map(([k, v]) => `${k}=${v}`).join('; '))
    }
    const response = await this.#app.request(`${APP_URL}${path}`, { ...init, headers })
    for (const line of response.headers.getSetCookie()) {
      const [, name, value] = /^([^=]+)=([^;]*)/.exec(line)!
      if (/max-age=0/i.test(line)) this.cookies.delete(name!)
      else this.cookies.set(name!, value!)
    }
    return response
  }

  /** Fills in the IdP's pages, and returns the path it sends the browser back to. */
  async authorize(returnTo = '/', user = 'alex'): Promise<string> {
    const login = await this.request(`/api/auth/login?return_to=${encodeURIComponent(returnTo)}`)
    let location = login.headers.get('location')!
    let body: URLSearchParams | undefined
    for (let step = 0; step < 8; step += 1) {
      const response = await fetch(location, {
        redirect: 'manual',
        ...(body && { method: 'POST', body }),
      })
      const next = response.headers.get('location')
      if (next) {
        location = new URL(next, location).href
        body = undefined
        if (location.startsWith(APP_URL)) return location.slice(APP_URL.length)
        continue
      }
      const form = /<form[^>]*action="([^"]+)"/.exec(await response.text())
      if (!form || body) throw new Error(`Dex didn't accept the sign-in (${response.status})`)
      location = new URL(form[1]!.replaceAll('&amp;', '&'), location).href
      body = new URLSearchParams({ login: `${user}@example.com`, password: 'demo-password' })
    }
    throw new Error('Too many redirects')
  }

  async signIn(returnTo?: string, user?: string): Promise<Response> {
    return this.request(await this.authorize(returnTo, user))
  }

  /** Calls the API as the app's page does. */
  async query(name: string, input?: unknown): Promise<Response> {
    const suffix = input === undefined ? '' : `?input=${encodeURIComponent(JSON.stringify(input))}`
    return this.request(`/api/trpc/${name}${suffix}`)
  }

  async mutate(name: string, input: unknown, origin: string | null = APP_URL): Promise<Response> {
    return this.request(`/api/trpc/${name}`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', ...(origin && { origin }) },
      body: JSON.stringify(input),
    })
  }
}
