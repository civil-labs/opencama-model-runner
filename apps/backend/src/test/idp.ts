/** Starts one Dex for all tests, with the demo's users and client. */
import { readFile } from 'node:fs/promises'
import { createServer } from 'node:net'
import { GenericContainer, Wait } from 'testcontainers'
import type { TestProject } from 'vitest/node'

declare module 'vitest' {
  interface ProvidedContext {
    issuer: string
  }
}

const config = new URL('../../demo/dex.yaml', import.meta.url)
const compose = new URL('../../../../compose.yaml', import.meta.url)
const DEMO_ISSUER = 'http://idp.localhost:4390/dex'

export default async function setup(project: TestProject) {
  // The issuer has the port in it, so it has to be known before Dex starts.
  const port = await freePort()
  const issuer = `http://localhost:${port}/dex`
  const image = /ghcr\.io\/dexidp\/dex:\S+/.exec(await readFile(compose, 'utf8'))![0]
  const content = (await readFile(config, 'utf8'))
    .replace(DEMO_ISSUER, issuer)
    // Lets a test get a token without the sign-in pages.
    .replace('oauth2:', 'oauth2:\n  passwordConnector: local')
  const container = await new GenericContainer(image)
    .withCommand(['dex', 'serve', '/etc/dex/test.yaml'])
    .withCopyContentToContainer([{ content, target: '/etc/dex/test.yaml' }])
    .withExposedPorts({ container: 4390, host: port })
    .withWaitStrategy(Wait.forHttp('/dex/.well-known/openid-configuration', 4390))
    .start()
  project.provide('issuer', issuer)
  return async () => void (await container.stop())
}

function freePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const server = createServer()
    server.once('error', reject)
    server.listen(0, () => {
      const address = server.address()
      server.close(() => {
        if (address && typeof address === 'object') resolve(address.port)
      })
    })
  })
}
