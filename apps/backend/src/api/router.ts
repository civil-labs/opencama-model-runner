import { initTRPC } from '@trpc/server'
import type { Services } from '../app.ts'

export interface ApiContext extends Services {
  userId: string | undefined
}

const t = initTRPC.context<ApiContext>().create({
  // The default sends the stack trace to the browser outside production.
  errorFormatter: ({ shape }) => ({ ...shape, data: { ...shape.data, stack: undefined } }),
})

export const appRouter = t.router({
  about: t.procedure.query(({ ctx }) => ({
    version: ctx.config.MODEL_RUNNER_VERSION,
    basemapStyleUrl: ctx.config.BASEMAP_STYLE_URL,
  })),
})
export type AppRouter = typeof appRouter
