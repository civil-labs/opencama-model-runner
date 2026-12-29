import { eq, sql } from 'drizzle-orm'
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest'
import { tables } from '../db/index.ts'
import { testApp } from '../test/app.ts'
import { APP_URL, Browser } from '../test/browser.ts'
import { testDatabase, type TestDatabase } from '../test/database.ts'
import { DEMO_CLIENT, DEMO_SCOPE, testStandIn, type TestStandIn } from '../test/stand-in.ts'
import { IdentityProvider } from './oidc.ts'
import { cookieNames, safeReturnTo } from './routes.ts'
import { hash, open, seal } from './seal.ts'

let database: TestDatabase
let standIn: TestStandIn
beforeAll(async () => {
  ;[database, standIn] = await Promise.all([testDatabase(), testStandIn()])
})
afterAll(() => Promise.all([database.close(), standIn.close()]))
afterEach(async () => {
  vi.restoreAllMocks()
  standIn.faults.unavailable = false
  await database.db.delete(tables.sessions)
  await database.db.delete(tables.users)
})

function start() {
  const made = testApp(database, {
    APP_URL,
    CIVIL_OS_URL: standIn.url,
    OIDC_CLIENT_ID: DEMO_CLIENT.id,
    OIDC_CLIENT_SECRET: DEMO_CLIENT.secret,
    OIDC_SCOPE: DEMO_SCOPE,
  })
  return { ...made, browser: new Browser(made.app) }
}

const sessions = () => database.db.select().from(tables.sessions)
const users = () => database.db.select().from(tables.users)
const reasons = (records: { attributes: Record<string, unknown> }[]) =>
  records.map(({ attributes }) => attributes['model_runner.reason']).filter(Boolean)
/** Makes every access token nearly out of date. */
const age = (seconds: number) =>
  database.db
    .update(tables.sessions)
    .set({ accessTokenExpiresAt: sql`now() + make_interval(secs => ${seconds})` })

describe('signing in', () => {
  it('finds or adds the user, and goes back to the page it started from', async () => {
    const { browser, lines, records } = start()
    expect((await browser.query('about')).status).toBe(401)
    const done = await browser.signIn('/projects?sort=name')
    expect(done.status).toBe(302)
    expect(done.headers.get('location')).toBe('/projects?sort=name')
    const about = await browser.query('about')
    expect(await about.json()).toMatchObject({
      result: { data: { user: { name: 'Alex Modeler', email: 'alex@example.com' } } },
    })

    await new Browser(start().app).signIn()
    expect(await users()).toHaveLength(1)
    expect(await sessions()).toHaveLength(2)

    const last = records().at(-1)!
    expect(last.attributes['user.id']).toBe((await users())[0]!.id)
    const logged = lines.join('')
    for (const secret of ['alex@example.com', 'Alex', ...browser.cookies.values(), 'code=']) {
      expect(logged).not.toContain(secret)
    }
  })

  it('keeps the tokens encrypted, and only a hash of the session ID', async () => {
    const { browser, services } = start()
    await browser.signIn()
    const [session] = await sessions()
    const id = browser.cookies.get(cookieNames(services.config).session)!
    expect(session!.idHash).toBe(hash(id))
    expect(JSON.stringify(session)).not.toContain(id)
    const key = services.config.SESSION_KEY
    const tokens = open(key, `session:${session!.idHash}`, session!.encryptedTokens)
    expect(tokens).toMatchObject({ accessToken: expect.stringMatching(/^ey/) as string })
    expect(open(key, 'session:another', session!.encryptedTokens)).toBeUndefined()
  })

  it('refuses the same answer twice', async () => {
    const { browser, records } = start()
    const callback = await browser.authorize()
    const replay = new Map(browser.cookies)
    expect((await browser.request(callback)).status).toBe(302)
    expect((await browser.request(callback)).status).toBe(400)
    // Even with the cookie it had, because the code has been used.
    for (const [name, value] of replay) browser.cookies.set(name, value)
    expect((await browser.request(callback)).status).toBe(400)
    expect(await sessions()).toHaveLength(1)
    expect(reasons(records())).toContain('no_attempt')
  })

  it("refuses an answer with another sign-in's state", async () => {
    const { browser } = start()
    const callback = await browser.authorize()
    await browser.request('/api/auth/login')
    expect((await browser.request(callback)).status).toBe(400)
    expect(await sessions()).toEqual([])
  })

  it('refuses a disabled user', async () => {
    const { browser, records } = start()
    await browser.signIn()
    await database.db.update(tables.users).set({ status: 'disabled' })
    const again = new Browser(start().app)
    const response = await again.signIn()
    expect(response.status).toBe(403)
    expect(await response.text()).toContain('disabled')
    expect(again.cookies.size).toBe(0)
    expect(records()).toBeDefined()
  })

  it("says so when civil-os can't be reached, and works once it can", async () => {
    const { browser } = start()
    standIn.faults.unavailable = true
    expect((await browser.request('/api/auth/login')).status).toBe(503)
    standIn.faults.unavailable = false
    expect((await browser.request('/api/auth/login')).status).toBe(302)
  })

  it('sets cookies that scripts and other sites cannot use', async () => {
    const { app, services } = testApp(database, { CIVIL_OS_URL: standIn.url })
    expect(cookieNames(services.config).session).toMatch(/^__Host-/)
    const out = await app.request('/api/auth/logout', {
      method: 'POST',
      headers: { origin: services.config.APP_URL },
    })
    const cookie = out.headers.get('set-cookie')!
    for (const part of ['HttpOnly', 'Secure', 'SameSite=Lax', 'Path=/']) {
      expect(cookie).toContain(part)
    }
  })

  it("doesn't trust an issuer on plain HTTP when the app is on HTTPS", async () => {
    const { app } = testApp(database, { CIVIL_OS_URL: standIn.url })
    expect((await app.request('/api/auth/login')).status).toBe(503)
  })
})

describe('where sign-in returns to', () => {
  it.each([
    ['/projects/1?tab=map#x', '/projects/1?tab=map#x'],
    [undefined, '/'],
    ['https://evil.example.com/', '/'],
    ['//evil.example.com', '/'],
    ['/\\evil.example.com', '/'],
    ['/\t/evil.example.com', '/'],
    ['/api/auth/logout', '/'],
    ['projects', '/'],
  ])('%j is %j', (given, expected) => {
    expect(safeReturnTo(given, APP_URL)).toBe(expected)
  })
})

describe('refreshing', () => {
  it('happens once for requests that arrive together, in two backends', async () => {
    const { browser } = start()
    await browser.signIn()
    const [before] = await sessions()
    await age(30)
    const refresh = vi.spyOn(IdentityProvider.prototype, 'refresh')
    const other = new Browser(start().app)
    for (const [name, value] of browser.cookies) other.cookies.set(name, value)
    const responses = await Promise.all(
      [browser, browser, browser, other, other].map((b) => b.query('about')),
    )
    expect(responses.map((r) => r.status)).toEqual([200, 200, 200, 200, 200])
    expect(refresh).toHaveBeenCalledTimes(1)
    const [after] = await sessions()
    expect(after!.accessTokenExpiresAt > new Date(Date.now() + 60_000)).toBe(true)
    expect(after!.encryptedTokens).not.toBe(before!.encryptedTokens)
  })

  it('ends the session when it is refused', async () => {
    const { browser, services, records } = start()
    await browser.signIn()
    const [session] = await sessions()
    await database.db.update(tables.sessions).set({
      encryptedTokens: seal(services.config.SESSION_KEY, `session:${session!.idHash}`, {
        accessToken: 'old',
        refreshToken: 'not one',
      }),
    })
    await age(30)
    expect((await browser.query('about')).status).toBe(401)
    expect(await sessions()).toEqual([])
    expect(reasons(records())).toContain('refresh_refused')
  })

  it("keeps the session when the IdP can't be reached", async () => {
    const { browser } = start()
    await browser.signIn()
    vi.spyOn(IdentityProvider.prototype, 'refresh').mockRejectedValue(new TypeError('fetch failed'))
    await age(30)
    expect((await browser.query('about')).status).toBe(200)
    await age(-1)
    expect((await browser.query('about')).status).toBe(500)
    expect(await sessions()).toHaveLength(1)
  })
})

describe('ending a session', () => {
  it('happens on the next request once the user is disabled', async () => {
    const { browser, records } = start()
    await browser.signIn()
    await database.db.update(tables.users).set({ status: 'disabled' })
    expect((await browser.query('about')).status).toBe(401)
    expect(await sessions()).toEqual([])
    expect(reasons(records())).toContain('disabled')
  })

  it('happens after a week', async () => {
    const { browser } = start()
    await browser.signIn()
    await database.db.update(tables.sessions).set({ expiresAt: sql`now()` })
    expect((await browser.query('about')).status).toBe(401)
    expect(await sessions()).toEqual([])
  })

  it('is what signing out does', async () => {
    const { browser, records } = start()
    await browser.signIn()
    const kept = new Map(browser.cookies)
    const headers = { origin: APP_URL }
    const out = await browser.request('/api/auth/logout', { method: 'POST', headers })
    expect(out.status).toBe(204)
    expect(browser.cookies.size).toBe(0)
    for (const [name, value] of kept) browser.cookies.set(name, value)
    expect((await browser.query('about')).status).toBe(401)
    expect(reasons(records())).toContain('signed_out')
  })
})

describe("a change asked for by another site's page", () => {
  it.each(['https://evil.example.com', 'null', null])('is refused from %j', async (origin) => {
    const { browser } = start()
    await browser.signIn()
    const headers: Record<string, string> = origin ? { origin } : {}
    const response = await browser.request('/api/auth/logout', { method: 'POST', headers })
    expect(response.status).toBe(403)
    expect(await sessions()).toHaveLength(1)
  })
})

it('gives each user their own ID, whatever the IdP calls them', async () => {
  const { app } = start()
  await new Browser(app).signIn('/', 'alex')
  await new Browser(app).signIn('/', 'sam')
  const found = await users()
  expect(found.map(({ name }) => name).sort()).toEqual(['Alex Modeler', 'Sam Modeler'])
  const [one] = await database.db
    .select()
    .from(tables.users)
    .where(eq(tables.users.id, found[0]!.id))
  expect(one!.subject).not.toBe(one!.id)
})
