/** The demo's tokens as the backend has them, to look for in what a browser was sent. */
import { readFile } from 'node:fs/promises'
import { parseEnv } from 'node:util'
import { open } from '../../apps/backend/src/auth/seal.ts'
import { compose } from './compose.ts'

export async function savedTokens(): Promise<{ accessToken: string; refreshToken?: string }[]> {
  const settings = parseEnv(await readFile(new URL('../../.env.demo', import.meta.url), 'utf8'))
  const key = Buffer.from(settings.SESSION_KEY!, 'base64')
  const rows = await compose(
    ...['exec', '-T', 'postgres', 'psql', '-U', 'model_runner_migrator', '-d', 'model_runner'],
    ...['-At', '-F', ' ', '-c', 'select id_hash, encrypted_tokens from sessions'],
  )
  return rows
    .trim()
    .split('\n')
    .map((row) => {
      const [idHash, sealed] = row.split(' ') as [string, string]
      return open<{ accessToken: string; refreshToken?: string }>(key, `session:${idHash}`, sealed)!
    })
}
