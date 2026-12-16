import { CUSTOM_RPC_HOSTS } from './constants'

export function securityHeaders(env: 'development' | 'production'): { key: string; value: string }[] {
  const scriptSrc = ["'self'", "'unsafe-inline'", ...(env === 'development' ? ["'unsafe-eval'"] : [])]
  // ws://localhost:* is the Mobile Wallet Adapter's local connection to the wallet app (Android Chrome).
  const connectSrc = ["'self'", 'https://api.jup.ag', ...CUSTOM_RPC_HOSTS.map((h) => `https://${h}`), 'ws://localhost:*']

  const csp = [
    "default-src 'self'",
    `script-src ${scriptSrc.join(' ')}`,
    "style-src 'self' 'unsafe-inline'",
    "img-src 'self' data: blob: https:",
    "font-src 'self'",
    `connect-src ${connectSrc.join(' ')}`,
    "frame-ancestors 'none'",
    "base-uri 'self'",
    "form-action 'self'",
    "object-src 'none'",
  ].join('; ')

  return [
    { key: 'Content-Security-Policy', value: csp },
    { key: 'X-Frame-Options', value: 'DENY' },
    { key: 'Referrer-Policy', value: 'no-referrer' },
    { key: 'X-Content-Type-Options', value: 'nosniff' },
    { key: 'Permissions-Policy', value: 'camera=(), microphone=(), geolocation=()' },
  ]
}
