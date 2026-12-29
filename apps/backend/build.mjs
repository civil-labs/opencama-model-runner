/** Bundles our own TypeScript. Packages from npm stay outside, in node_modules. */
import { readFile } from 'node:fs/promises'
import { build } from 'esbuild'

const { dependencies } = JSON.parse(await readFile(new URL('package.json', import.meta.url)))
await build({
  entryPoints: ['src/main.ts', 'src/setup.ts', 'src/stand-in/main.ts'],
  outbase: 'src',
  outdir: 'dist',
  bundle: true,
  platform: 'node',
  target: 'node22',
  format: 'esm',
  sourcemap: true,
  external: Object.keys(dependencies)
    .filter((name) => !name.startsWith('@model-runner/'))
    .flatMap((name) => [name, `${name}/*`]),
})
