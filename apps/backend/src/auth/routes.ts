/** Sign-in and sign-out, and the session that every other request carries. */
import { Hono, type Context, type MiddlewareHandler } from 'hono'
import { deleteCookie, getCookie, setCookie } from 'hono/cookie'
import type { CookieOptions } from 'hono/utils/cookie'
import type { AppEnv } from '../app.ts'
import type { Config } from '../config.ts'
import { exceptionAttributes, type Logger } from '../logging/logger.ts'
import type { Attempt, IdentityProvider } from './oidc.ts'
import { page } from './page.ts'
import { open, seal } from './seal.ts'
import { SESSION_SECONDS, type Sessions } from './sessions.ts'

const ATTEMPT_SECONDS = 600
const ATTEMPT = 'sign-in'

interface Auth {
  config: Config
  logger: Logger
  idp: IdentityProvider
  sessions: Sessions
}

interface Saved extends Attempt {
  returnTo: string
  until: number
}

/** With HTTPS, the browser itself refuses these names from anywhere but this host. */
export function cookieNames(config: Config) {
  const prefix = isSecure(config) ? '__Host-' : ''
  return { session: `${prefix}model_runner_session`, attempt: `${prefix}model_runner_sign_in` }
}
const isSecure = (config: Config) => config.APP_URL.startsWith('https:')

const cookieOptions = (config: Config, maxAge: number): CookieOptions => ({
  httpOnly: true,
  secure: isSecure(config),
  sameSite: 'Lax',
  path: '/',
  maxAge,
})

/** A path in this app, or its first page. Never another site. */
export function safeReturnTo(given: string | undefined, appUrl: string): string {
  if (!given?.startsWith('/')) return '/'
  const url = URL.canParse(given, appUrl) ? new URL(given, appUrl) : undefined
  // Browsers read "//host" and "/\host" as another site. So does URL.
  if (url?.origin !== new URL(appUrl).origin || url.pathname.startsWith('/api/')) return '/'
  return `${url.pathname}${url.search}${url.hash}`
}

export function authRoutes({ config, logger, idp, sessions }: Auth) {
  const names = cookieNames(config)
  const app = new Hono<AppEnv>()

  const refused = (c: Context, reason: string, status: 400 | 403 | 503, text: string) => {
    logger.log(
      status === 503 ? 'error' : 'warn',
      'Sign-in refused',
      { 'model_runner.reason': reason },
      'model_runner.session.refused',
    )
    return c.html(page("Sign-in didn't finish", text, 'Try again'), status)
  }

  app.get('/login', async (c) => {
    const returnTo = safeReturnTo(c.req.query('return_to'), config.APP_URL)
    try {
      const { url, attempt } = await idp.start()
      const saved: Saved = { ...attempt, returnTo, until: Date.now() + ATTEMPT_SECONDS * 1000 }
      setCookie(
        c,
        names.attempt,
        seal(config.SESSION_KEY, ATTEMPT, saved),
        cookieOptions(config, ATTEMPT_SECONDS),
      )
      return c.redirect(url.href)
    } catch (error) {
      logger.log('error', 'Could not start a sign-in', exceptionAttributes(error))
      return refused(c, 'unreachable', 503, "civil-os or its sign-in page can't be reached.")
    }
  })

  app.get('/callback', async (c) => {
    const sealed = getCookie(c, names.attempt)
    // Used once, whatever happens next.
    deleteCookie(c, names.attempt, cookieOptions(config, 0))
    const saved = sealed ? open<Saved>(config.SESSION_KEY, ATTEMPT, sealed) : undefined
    if (!saved || saved.until < Date.now()) {
      return refused(c, 'no_attempt', 400, 'It took too long, or was started in another tab.')
    }
    let result
    try {
      result = await idp.finish(new URL(c.req.url).search, saved)
    } catch (error) {
      // The message can hold what the IdP sent, so only the kind is logged.
      const reason = error instanceof Error ? error.name : 'unknown'
      return refused(c, reason, 400, "The sign-in page's answer wasn't accepted.")
    }
    const id = await sessions.start(result.identity, result.tokens)
    if (!id) {
      const text = 'Your account is disabled. Ask an administrator to enable it.'
      return c.html(page("You can't sign in", text), 403)
    }
    setCookie(c, names.session, id, cookieOptions(config, SESSION_SECONDS))
    return c.redirect(saved.returnTo)
  })

  app.post('/logout', async (c) => {
    const id = getCookie(c, names.session)
    if (id) await sessions.signOut(id)
    deleteCookie(c, names.session, cookieOptions(config, 0))
    return c.body(null, 204)
  })
  return app
}

/** Finds the request's session, if it has one. What needs one checks for it. */
export function loadSession({ config, sessions }: Auth): MiddlewareHandler<AppEnv> {
  const { session: name } = cookieNames(config)
  return async (c, next) => {
    const id = getCookie(c, name)
    if (id) {
      const session = await sessions.find(id)
      if (session) {
        c.set('session', session)
        c.set('userId', session.user.id)
      } else {
        deleteCookie(c, name, cookieOptions(config, 0))
      }
    }
    await next()
  }
}

/** Refuses a change that another site's page asked for. */
export function checkOrigin(config: Config): MiddlewareHandler<AppEnv> {
  return async (c, next) => {
    const changes = c.req.method !== 'GET' && c.req.method !== 'HEAD'
    if (changes && c.req.header('origin') !== config.APP_URL) {
      return c.json({ error: 'This came from another site.' }, 403)
    }
    return next()
  }
}
