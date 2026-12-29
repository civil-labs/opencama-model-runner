import { execFile } from 'node:child_process'
import { promisify } from 'node:util'

const run = promisify(execFile)
export const docker = async (...args: string[]) =>
  (await run('docker', args, { maxBuffer: 256 * 1024 * 1024 })).stdout

/** Runs a Compose command on the demo that run.sh started. */
export const compose = (...args: string[]) =>
  docker('compose', '-p', 'model-runner-e2e', ...args)
