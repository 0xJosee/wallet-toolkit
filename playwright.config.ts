import { defineConfig } from '@playwright/test'

/** Which kind of server a run tests; a test reads it as `testInfo.config.metadata.build`. */
export type E2EBuild = 'development' | 'production'

/**
 * The e2e suite against the server `command` starts on port 3100. An existing (even empty)
 * variable wins over .env files, so the suite always runs without a repo URL.
 */
export function e2eConfig(
  command: string,
  server: { reuseExistingServer: boolean; timeout: number },
  build: E2EBuild,
) {
  return defineConfig({
    testDir: 'e2e',
    metadata: { build },
    use: { baseURL: 'http://localhost:3100' },
    webServer: { command, url: 'http://localhost:3100', ...server, env: { NEXT_PUBLIC_REPO_URL: '' } },
  })
}

export default e2eConfig('pnpm dev --port 3100', { reuseExistingServer: !process.env.CI, timeout: 120_000 }, 'development')
