import { signedIn, t } from './procedures.ts'

export const appRouter = t.router({
  about: signedIn.query(({ ctx }) => ({
    version: ctx.config.MODEL_RUNNER_VERSION,
    basemapStyleUrl: ctx.config.BASEMAP_STYLE_URL,
    user: ctx.session.user,
  })),
})
export type AppRouter = typeof appRouter
