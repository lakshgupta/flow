import { defineConfig, devices } from '@playwright/test';

export default defineConfig({
  testDir: './tests',
  fullyParallel: true,
  forbidOnly: !!process.env.CI,
  retries: process.env.CI ? 2 : 0,
  workers: process.env.CI ? 1 : undefined,
  reporter: 'html',
  use: {
    baseURL: 'http://localhost:5174', // Vite dev server port
    trace: 'on-first-retry',
  },
  // Start the frontend for the specs that drive the real UI through mocked
  // APIs (`npm run test:visual`), so the suite is self-contained instead of
  // requiring a hand-started dev server. The real-browser suites
  // (`tests/*-real.spec.ts`) build and launch their own `flow service` and do
  // not use this server.
  webServer: {
    command: 'npm run dev -- --port 5174 --strictPort',
    url: 'http://localhost:5174',
    reuseExistingServer: !process.env.CI,
    timeout: 120_000,
  },
  projects: [
    {
      name: 'chromium',
      use: { ...devices['Desktop Chrome'] },
    },
    {
      name: 'firefox',
      use: { ...devices['Desktop Firefox'] },
    },
    {
      name: 'webkit',
      use: { ...devices['Desktop Safari'] },
    },
  ],
  expect: {
    toHaveScreenshot: {
      threshold: 0.2, // Allow for small differences
    },
  },
});