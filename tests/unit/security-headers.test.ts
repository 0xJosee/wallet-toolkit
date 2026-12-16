import { describe, expect, it } from 'vitest'
import { securityHeaders } from '@/config/security-headers'

describe('securityHeaders', () => {
  it('builds the production CSP: a connect-src allowlist and no unsafe-eval', () => {
    const csp = securityHeaders('production').find((h) => h.key === 'Content-Security-Policy')!.value
    expect(csp).toContain("connect-src 'self' https://api.jup.ag https://*.helius-rpc.com")
    expect(csp).toContain("frame-ancestors 'none'")
    expect(csp).toContain("object-src 'none'")
    expect(csp).not.toContain('unsafe-eval')
  })

  it('lets the Mobile Wallet Adapter reach its local websocket in production', () => {
    const csp = securityHeaders('production').find((h) => h.key === 'Content-Security-Policy')!.value
    const connect = csp.split('; ').find((d) => d.startsWith('connect-src '))!
    expect(connect.split(' ')).toContain('ws://localhost:*')
  })

  it('allows unsafe-eval only in development', () => {
    const csp = securityHeaders('development').find((h) => h.key === 'Content-Security-Policy')!.value
    expect(csp).toContain("'unsafe-eval'")
  })

  it('includes the standard hardening headers', () => {
    expect(securityHeaders('production').map((h) => h.key)).toEqual(
      expect.arrayContaining(['X-Frame-Options', 'Referrer-Policy', 'X-Content-Type-Options', 'Permissions-Policy']),
    )
  })
})
