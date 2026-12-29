import { datasetsRouter } from './datasets.ts'
import { signedIn, t } from './procedures.ts'
import { projectsRouter } from './projects.ts'
import { propertiesRouter } from './properties.ts'
import { runsRouter } from './runs.ts'
import { salesRouter } from './sales.ts'

export const appRouter = t.router({
  about: signedIn.query(({ ctx }) => ({
    version: ctx.config.MODEL_RUNNER_VERSION,
    basemapStyleUrl: ctx.config.BASEMAP_STYLE_URL,
    user: ctx.session.user,
  })),
  datasets: datasetsRouter,
  projects: projectsRouter,
  properties: propertiesRouter,
  runs: runsRouter,
  sales: salesRouter,
})
export type AppRouter = typeof appRouter
