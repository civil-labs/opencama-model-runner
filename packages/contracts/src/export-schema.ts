/** Writes the settings' JSON Schema into the worker's package. */
import { writeFileSync } from 'node:fs'
import { settingsJsonSchema } from './project-settings.ts'

export const schemaFile = new URL(
  '../../../apps/worker/src/model_runner_worker/project_settings.schema.json',
  import.meta.url,
)

export function schemaText(): string {
  return JSON.stringify(settingsJsonSchema(), null, 2) + '\n'
}

if (import.meta.main) writeFileSync(schemaFile, schemaText())
