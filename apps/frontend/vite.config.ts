import stylex from '@stylexjs/unplugin/vite'
import react from '@vitejs/plugin-react'
import type { PluginOption } from 'vite'
import { defineConfig } from 'vitest/config'

export default defineConfig({
  plugins: [stylex() as PluginOption, react()],
  server: {
    port: 3020,
    strictPort: true,
    // The backend, from `pnpm --filter @model-runner/backend dev` or Compose. Its
    // APP_URL has to be this server's address, or it refuses changes and sign-ins.
    proxy: { '/api': 'http://localhost:4320' },
  },
  test: { environment: 'jsdom', setupFiles: ['src/test/setup.ts'] },
})
