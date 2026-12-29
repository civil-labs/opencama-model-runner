import { defineConfig } from 'vitest/config'

export default defineConfig({
  test: {
    globalSetup: ['./src/test/postgres.ts', './src/test/idp.ts', './src/test/county.ts'],
    hookTimeout: 60_000,
  },
})
