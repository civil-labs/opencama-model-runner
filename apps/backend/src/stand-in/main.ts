/** Runs the stand-in for the demo (compose.yaml's `demo` profile). */
import { createStandIn } from './server.ts'

const { DEMO_DATASET = '/demo/dataset', DEMO_ISSUER, DEMO_URL, PORT = '4391' } = process.env
if (!DEMO_ISSUER || !DEMO_URL) throw new Error('Set DEMO_ISSUER and DEMO_URL')

const { server } = await createStandIn({
  folder: DEMO_DATASET,
  issuer: DEMO_ISSUER,
  publicUrl: DEMO_URL,
})
server.listen(Number(PORT), () => console.log(`Stand-in for civil-os on port ${PORT}`))
process.once('SIGTERM', () => process.exit(0))
