import { describe, expect, it } from 'vitest'
import { DEFAULT_SETTINGS, isAllowedCustomRpc, requiresOwnKeys } from '@/lib/settings'

describe('isAllowedCustomRpc', () => {
  it('allows https subdomain of wildcard host', () => {
    expect(isAllowedCustomRpc('https://mainnet.helius-rpc.com/?api-key=x')).toBe(true)
  })
  it('allows exact host', () => {
    expect(isAllowedCustomRpc('https://rpc.ankr.com/solana')).toBe(true)
  })
  it('rejects http', () => {
    expect(isAllowedCustomRpc('http://mainnet.helius-rpc.com')).toBe(false)
  })
  it('rejects lookalikes', () => {
    expect(isAllowedCustomRpc('https://evil.com/helius-rpc.com')).toBe(false)
    expect(isAllowedCustomRpc('https://helius-rpc.com.evil.com')).toBe(false)
  })
  it('wildcard does not match the bare host', () => {
    expect(isAllowedCustomRpc('https://helius-rpc.com')).toBe(false)
  })
  it('rejects invalid urls', () => {
    expect(isAllowedCustomRpc('not a url')).toBe(false)
  })
})

describe('requiresOwnKeys', () => {
  it('shared keys up to 20 wallets', () => {
    expect(requiresOwnKeys(20, DEFAULT_SETTINGS)).toEqual({ rpc: false, jupiter: false })
  })
  it('own keys above 20 wallets', () => {
    expect(requiresOwnKeys(21, DEFAULT_SETTINGS)).toEqual({ rpc: true, jupiter: true })
  })
  it('custom rpc satisfies rpc', () => {
    expect(
      requiresOwnKeys(21, { ...DEFAULT_SETTINGS, customSolRpc: 'https://x.helius-rpc.com' }),
    ).toEqual({ rpc: false, jupiter: true })
  })
  it('jupiter key satisfies jupiter', () => {
    expect(requiresOwnKeys(21, { ...DEFAULT_SETTINGS, jupiterApiKey: 'k' })).toEqual({
      rpc: true,
      jupiter: false,
    })
  })
})
