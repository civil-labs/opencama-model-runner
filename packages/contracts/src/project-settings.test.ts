import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import examples from '../examples/project-settings.json' with { type: 'json' }
import { schemaFile, schemaText } from './export-schema.ts'
import { projectSettings, runnableSettings } from './project-settings.ts'

describe('settings a job runs with', () => {
  it.each(examples.accepted)('accepts $name', ({ settings }) => {
    expect(runnableSettings.safeParse(settings).error).toBeUndefined()
  })
  it.each(examples.refused)('refuses $name', ({ settings }) => {
    expect(runnableSettings.safeParse(settings).success).toBe(false)
  })
})

it('lets a saved project have no groups yet', () => {
  const settings = { ...examples.accepted[0]!.settings, groups: [] }
  expect(projectSettings.safeParse(settings).success).toBe(true)
})

it("matches the worker's copy of the schema (run pnpm schema:export)", () => {
  expect(readFileSync(schemaFile, 'utf8')).toBe(schemaText())
})
