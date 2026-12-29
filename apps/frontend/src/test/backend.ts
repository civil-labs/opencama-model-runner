/** A pretend API for tests of pages: an answer for each procedure, by name. */
import type { ProjectSettings, Step } from '@model-runner/contracts'
import { vi } from 'vitest'
import type { Project } from '../projects/editor.ts'
import { exampleProject } from './project.ts'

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

const about = () => ({ version: 'dev', basemapStyleUrl: 'https://tiles.example.com/s.json' })
type Save = { settingsVersion: number; settings: ProjectSettings }

/** An API with one project, which it keeps. */
export function withProject(
  changes: Partial<Project> = {},
  others: Record<string, Answer> = {},
) {
  let project = { ...exampleProject, ...changes }
  const saved = () => {
    const { settings, settingsVersion, acceptedSteps } = project
    return { settings, settingsVersion, acceptedSteps }
  }
  return backend({
    about,
    'projects.list': () => [],
    'projects.get': () => project,
    'projects.save': ({ settingsVersion, settings }: Save) => {
      if (settingsVersion !== project.settingsVersion) throw new Refusal(409, 'Reload the page.')
      project = { ...project, settings, settingsVersion: settingsVersion + 1, acceptedSteps: [] }
      return saved()
    },
    'projects.confirm': ({ step }: { step: Step }) => {
      const { settingsVersion } = project
      project = { ...project, acceptedSteps: [...project.acceptedSteps, step], settingsVersion: settingsVersion + 1 }
      return saved()
    },
    'properties.map': () => ({ bounds: null, parcelIds: [] }),
    'properties.completeness': () => [
      { name: 'land_use', parcels: { has: 1995, of: 1995 }, sales: { has: 999, of: 1000 } },
      { name: 'bldg_type', parcels: { has: 1, of: 1500 }, sales: { has: 0, of: 0 } },
    ],
    'sales.check': () => ({ last: null, job: null }),
    'sales.counts': () => ({ groups: [], noGroup: {} }),
    'sales.list': () => ({ sales: [], next: null }),
    'runs.list': () => [],
    'sales.map': () => ({ used: [], flagged: [], leftOut: [] }),
    ...others,
  })
}
