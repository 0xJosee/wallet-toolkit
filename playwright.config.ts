import { defineConfig } from '@playwright/test'

/**
 * The e2e suite against the server `command` starts on port 3100. An existing (even empty)
 * variable wins over .env files, so the suite always runs without a repo URL.
 */
export function e2eConfig(command: string, server: { reuseExistingServer: boolean; timeout: number }) {
  return defineConfig({
    testDir: 'e2e',
    use: { baseURL: 'http://localhost:3100' },
    webServer: { command, url: 'http://localhost:3100', ...server, env: { NEXT_PUBLIC_REPO_URL: '' } },
  })
}

export default e2eConfig('pnpm dev --port 3100', { reuseExistingServer: !process.env.CI, timeout: 120_000 })
