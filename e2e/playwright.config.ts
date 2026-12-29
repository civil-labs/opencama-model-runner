import { defineConfig } from '@playwright/test'

export default defineConfig({
  testDir: 'tests',
  // One story, in order. Trying again would hide what went wrong.
  workers: 1,
  retries: 0,
  forbidOnly: Boolean(process.env.CI),
  reporter: 'list',
  // A run of the models takes a few minutes on a small machine.
  timeout: 15 * 60_000,
  expect: { timeout: 20_000 },
  use: {
    baseURL: 'http://localhost:4320',
    browserName: 'chromium',
    viewport: { width: 1400, height: 900 },
    screenshot: 'only-on-failure',
    actionTimeout: 20_000,
    // The map needs WebGL, which a machine without a graphics card has to draw in software.
    launchOptions: { args: ['--use-angle=swiftshader', '--enable-unsafe-swiftshader'] },
  },
  projects: [
    { name: 'browser', testMatch: 'success.spec.ts' },
    { name: 'collector', testMatch: 'collector.spec.ts', dependencies: ['browser'] },
  ],
})
