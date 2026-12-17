import { describe, expect, it } from 'vitest'
import { isAllowedCustomRpc } from '@/lib/settings'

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
