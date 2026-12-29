/** Makes a synthetic county once for all tests, prepared as the worker does on import. */
import { execFile } from 'node:child_process'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { promisify } from 'node:util'
import type { TestProject } from 'vitest/node'

declare module 'vitest' {
  interface ProvidedContext {
    /** A folder with `dataset`, as downloaded, and `prepared`. */
    county: string
  }
}

const run = promisify(execFile)
const worker = fileURLToPath(new URL('../../../worker', import.meta.url))
const backend = fileURLToPath(new URL('../..', import.meta.url))

/** Runs Python with the worker's packages. */
export const python = (...args: string[]) =>
  run('uv', ['run', '--project', worker, '--locked', 'python', ...args])

export async function makeCounty(folder: string, parcels: number, outlinePoints = 5) {
  const command = ['-m', 'model_runner_worker']
  const sizes = ['--parcels', `${parcels}`, '--outline-points', `${outlinePoints}`]
  await python(...command, 'synthetic', folder, ...sizes)
  await python(...command, 'prepare', join(folder, 'dataset'), join(folder, 'prepared'))
}

export const installSpatial = () => run('node', ['install-spatial.mjs'], { cwd: backend })

export default async function setup(project: TestProject) {
  const folder = await mkdtemp(join(tmpdir(), 'model-runner-county-'))
  await Promise.all([makeCounty(folder, 600), installSpatial()])
  project.provide('county', folder)
  return () => rm(folder, { recursive: true })
}
