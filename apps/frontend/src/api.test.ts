import { QueryClient, QueryObserver } from '@tanstack/react-query'
import { expect, it, vi } from 'vitest'
import { askAgain } from './api.ts'

it("doesn't keep an answer from before the change, even a query's first", async () => {
  const answers: ((state: string) => void)[] = []
  const queryClient = new QueryClient()
  const observer = new QueryObserver(queryClient, {
    queryKey: ['check'],
    queryFn: () => new Promise<string>((resolve) => answers.push(resolve)),
  })
  const stop = observer.subscribe(() => {})
  expect(answers).toHaveLength(1)
  const asked = askAgain(queryClient, { queryKey: ['check'] })
  await vi.waitFor(() => expect(answers).toHaveLength(2))
  answers[0]!('before')
  answers[1]!('after')
  await asked
  expect(observer.getCurrentResult().data).toBe('after')
  stop()
})
