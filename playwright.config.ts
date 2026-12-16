import { defineConfig } from '@playwright/test'

export default defineConfig({
  testDir: 'e2e',
  use: { baseURL: 'http://localhost:3100' },
  webServer: {
    command: 'pnpm dev --port 3100',
    url: 'http://localhost:3100',
    reuseExistingServer: !process.env.CI,
    timeout: 120_000,
    // An existing (even empty) variable wins over .env files: the suite always runs without a repo URL.
    env: { NEXT_PUBLIC_REPO_URL: '' },
  },
})
