import { initTRPC, TRPCError } from '@trpc/server'
import type { Services } from '../app.ts'
import type { Session } from '../auth/sessions.ts'

export interface ApiContext extends Services {
  session: Session | undefined
}

export const t = initTRPC.context<ApiContext>().create({
  // The default sends the stack trace to the browser outside production.
  errorFormatter: ({ shape }) => ({ ...shape, data: { ...shape.data, stack: undefined } }),
})

/** For everything: there's nothing to see without signing in. */
export const signedIn = t.procedure.use(({ ctx, next }) => {
  if (!ctx.session) throw new TRPCError({ code: 'UNAUTHORIZED', message: 'Sign in first.' })
  return next({ ctx: { ...ctx, session: ctx.session } })
})
