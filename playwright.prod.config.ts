import { e2eConfig } from './playwright.config'

// The same suite against a production build: the production CSP (no 'unsafe-eval'), minified
// bundles, no dev overlay. Never reuses a running server, so a dev server on 3100 cannot stand in.
export default e2eConfig(
  'pnpm build && pnpm start --port 3100',
  { reuseExistingServer: false, timeout: 300_000 },
  'production',
)
