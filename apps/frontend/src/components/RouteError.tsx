import { useQueryErrorResetBoundary } from '@tanstack/react-query'
import { useRouter, type ErrorComponentProps } from '@tanstack/react-router'
import { statusOf } from '../api.ts'
import { ErrorAlert } from './ErrorAlert.tsx'

/** A page that couldn't load: why, and a way to try again. */
export function RouteError({ error, reset }: ErrorComponentProps) {
  const router = useRouter()
  const queries = useQueryErrorResetBoundary()
  // The page is on its way to sign-in. If it isn't, signing in didn't last.
  if (statusOf(error) === 401) {
    return (
      <p role="alert">
        You need to sign in. <a href="/api/auth/login">Sign in</a>
      </p>
    )
  }
  return (
    <>
      <ErrorAlert error={error} />
      <button
        type="button"
        onClick={() => {
          queries.reset()
          reset()
          void router.invalidate()
        }}
      >
        Try again
      </button>
    </>
  )
}
