/** Where to get the source of what's running, which openavmkit's license asks for. */

/** The commit in apps/worker/pyproject.toml. A test keeps them the same. */
export const OPENAVMKIT_COMMIT = 'f49c61892f69d9d6d3fa061510d4871fa16cc694'
export const OPENAVMKIT_URL = `https://github.com/larsiusprime/openavmkit/tree/${OPENAVMKIT_COMMIT}`

const REPO = 'https://github.com/civil-labs/opencama-model-runner'

/** Images are built with their commit as the version: sha-<commit>. This repo's are SHA-256, so 64 long. */
export function sourceUrl(version: string | undefined): string {
  const commit = /^sha-([0-9a-f]{40}|[0-9a-f]{64})$/.exec(version ?? '')?.[1]
  return commit ? `${REPO}/tree/${commit}` : REPO
}
