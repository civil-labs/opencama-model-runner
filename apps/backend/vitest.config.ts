import { defineConfig } from 'vitest/config'

export default defineConfig({
  test: { globalSetup: ['./src/test/postgres.ts', './src/test/idp.ts'], hookTimeout: 60_000 },
})
