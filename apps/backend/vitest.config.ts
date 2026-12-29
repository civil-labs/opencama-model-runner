import { defineConfig } from 'vitest/config'

export default defineConfig({
  test: { globalSetup: './src/test/postgres.ts', hookTimeout: 60_000 },
})
