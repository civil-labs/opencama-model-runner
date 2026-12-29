/** The built frontend, served from the same origin as the API. */
import { existsSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { serveStatic } from '@hono/node-server/serve-static'
import { Hono, type Context, type MiddlewareHandler } from 'hono'
import { compress } from 'hono/compress'
import { secureHeaders } from 'hono/secure-headers'
import type { AppEnv } from './app.ts'
import type { Config } from './config.ts'

/** Where the image has it, beside the backend's own code. */
export const FRONTEND = fileURLToPath(new URL('../public', import.meta.url))

const YEAR_SECONDS = 365 * 24 * 60 * 60

/** For every response, the API's too. */
export function securityHeaders({ BASEMAP_STYLE_URL, BASEMAP_ORIGINS }: Config): MiddlewareHandler {
  const basemap = [...new Set([new URL(BASEMAP_STYLE_URL).origin, ...BASEMAP_ORIGINS])]
  return secureHeaders({
    contentSecurityPolicy: {
      defaultSrc: ["'none'"],
      scriptSrc: ["'self'"],
      // MapLibre's worker is one of the app's own files.
      workerSrc: ["'self'"],
      styleSrc: ["'self'"],
      connectSrc: ["'self'", ...basemap],
      // MapLibre makes images from the basemap's icons and its own stylesheet.
      imgSrc: ["'self'", 'data:', 'blob:', ...basemap],
      baseUri: ["'none'"],
      formAction: ["'none'"],
      frameAncestors: ["'none'"],
    },
    referrerPolicy: 'strict-origin-when-cross-origin',
    xFrameOptions: 'DENY',
    // Whatever provides HTTPS in front of this decides about that.
    strictTransportSecurity: false,
  })
}

export function serveFrontend(folder: string) {
  const app = new Hono<AppEnv>()
  // In development, Vite serves it.
  if (!existsSync(folder)) return app

  app.use(compress())
  app.use(
    '/assets/*',
    serveStatic({
      root: folder,
      onFound: (_, c) => c.header('Cache-Control', `public, max-age=${YEAR_SECONDS}, immutable`),
    }),
  )
  // Not the page: a script from an old release has to fail as a script.
  app.all('/assets/*', (c) => c.text('Not found', 404))
  const fresh = (_: string, c: Context) => c.header('Cache-Control', 'no-cache')
  app.get('*', serveStatic({ root: folder, onFound: fresh }))
  app.get('*', serveStatic({ root: folder, path: 'index.html', onFound: fresh }))
  return app
}
