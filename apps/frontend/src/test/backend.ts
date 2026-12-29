/** A pretend API for tests of pages: an answer for each procedure, by name. */
import { vi } from 'vitest'

type Answer = (input: never) => unknown
export class Refusal extends Error {
  readonly httpStatus: number
  constructor(httpStatus: number, message: string) {
    super(message)
    this.httpStatus = httpStatus
  }
}

export function backend(procedures: Record<string, Answer>) {
  const calls: { name: string; input: unknown }[] = []
  vi.stubGlobal(
    'fetch',
    vi.fn((request: string, init?: { method?: string; body?: string }) => {
      const url = new URL(request, 'http://localhost')
      const names = url.pathname.replace('/api/trpc/', '').split(',')
      const text = init?.method === 'POST' ? init.body : url.searchParams.get('input')
      const inputs = JSON.parse(text ?? '{}') as Record<string, never>
      const answers = names.map((name, i) => {
        calls.push({ name, input: inputs[i] })
        try {
          if (!procedures[name]) throw new Refusal(404, `The test has no answer for ${name}`)
          return { result: { data: procedures[name](inputs[i]!) ?? null } }
        } catch (error) {
          const { httpStatus, message } = error as Refusal
          return { error: { message, code: -32000, data: { httpStatus } } }
        }
      })
      return Promise.resolve(Response.json(answers, { status: 207 }))
    }),
  )
  /** What each call to a procedure was given. */
  return { inputs: (name: string) => calls.filter((c) => c.name === name).map((c) => c.input) }
}
