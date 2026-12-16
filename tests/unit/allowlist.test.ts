import { describe, expect, it } from 'vitest'
import { STAKE_PROGRAM_ID } from '@/config/constants'
import { matchJupRoute, validateRpcPayload } from '@/server/allowlist'

const rpc = (method: string, params: unknown[] = []) => ({ jsonrpc: '2.0', id: 1, method, params })

describe('validateRpcPayload', () => {
  it('accepts allowlisted methods', () => {
    expect(validateRpcPayload(rpc('getBalance', ['x']))).toEqual({ ok: true })
  })
  it('rejects other methods', () => {
    expect(validateRpcPayload(rpc('requestAirdrop')).ok).toBe(false)
  })
  it('rejects batches over 20 and accepts 20', () => {
    expect(validateRpcPayload(Array(21).fill(rpc('getBalance'))).ok).toBe(false)
    expect(validateRpcPayload(Array(20).fill(rpc('getBalance')))).toEqual({ ok: true })
  })
  it('rejects empty batches and non-objects', () => {
    expect(validateRpcPayload([]).ok).toBe(false)
    expect(validateRpcPayload('x').ok).toBe(false)
    expect(validateRpcPayload(null).ok).toBe(false)
    expect(validateRpcPayload({ jsonrpc: '2.0', id: 1 }).ok).toBe(false)
  })
  it('rejects a batch containing one forbidden method', () => {
    expect(validateRpcPayload([rpc('getBalance'), rpc('requestAirdrop')]).ok).toBe(false)
  })
  it('restricts getProgramAccounts to the stake program with a memcmp filter', () => {
    const key = 'So11111111111111111111111111111111111111112'
    const memcmp = { filters: [{ memcmp: { offset: 44, bytes: key } }] }
    const at = (offset: number, bytes: unknown) => rpc('getProgramAccounts', [STAKE_PROGRAM_ID, { filters: [{ memcmp: { offset, bytes } }] }])
    expect(validateRpcPayload(at(12, key)).ok).toBe(true)
    expect(validateRpcPayload(at(0, key)).ok).toBe(false)
    expect(validateRpcPayload(at(44, 'x')).ok).toBe(false)
    expect(validateRpcPayload(at(44, 123)).ok).toBe(false)
    expect(validateRpcPayload(rpc('getProgramAccounts', [STAKE_PROGRAM_ID, memcmp])).ok).toBe(true)
    expect(validateRpcPayload(rpc('getProgramAccounts', ['TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA', {}])).ok).toBe(false)
    expect(validateRpcPayload(rpc('getProgramAccounts', [STAKE_PROGRAM_ID, {}])).ok).toBe(false)
    expect(validateRpcPayload(rpc('getProgramAccounts', [STAKE_PROGRAM_ID])).ok).toBe(false)
    expect(validateRpcPayload(rpc('getProgramAccounts', [STAKE_PROGRAM_ID, { filters: [{ dataSize: 200 }] }])).ok).toBe(false)
  })
})

describe('matchJupRoute', () => {
  it('matches allowed routes', () => {
    expect(matchJupRoute('GET', ['swap', 'v2', 'order'])).toEqual({ upstreamPath: 'swap/v2/order', cacheSeconds: 0 })
    expect(matchJupRoute('POST', ['swap', 'v2', 'execute'])).toEqual({ upstreamPath: 'swap/v2/execute', cacheSeconds: 0 })
    expect(matchJupRoute('GET', ['price', 'v3'])).toEqual({ upstreamPath: 'price/v3', cacheSeconds: 30 })
    expect(matchJupRoute('GET', ['tokens', 'v2', 'search'])).toEqual({ upstreamPath: 'tokens/v2/search', cacheSeconds: 3600 })
  })
  it('rejects unknown routes and wrong methods', () => {
    expect(matchJupRoute('GET', ['swap', 'v1', 'quote'])).toBeNull()
    expect(matchJupRoute('POST', ['price', 'v3'])).toBeNull()
    expect(matchJupRoute('GET', ['price', 'v3', 'extra'])).toBeNull()
    expect(matchJupRoute('GET', ['price', '..', 'v3'])).toBeNull()
  })
})
