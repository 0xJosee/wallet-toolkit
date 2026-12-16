import { describe, expect, it } from 'vitest'
import { formatUsd, lamportsToSol, rawToUi, shortAddr, uiToRaw } from '@/lib/format'

describe('format', () => {
  it('lamportsToSol', () => {
    expect(lamportsToSol(2_039_280n)).toBe('0.00203928')
    expect(lamportsToSol(1_000_000_000n)).toBe('1')
    expect(lamportsToSol(0n)).toBe('0')
  })
  it('rawToUi', () => {
    expect(rawToUi(1_500_000n, 6)).toBe('1.5')
    expect(rawToUi(42n, 0)).toBe('42')
  })
  it('uiToRaw', () => {
    expect(uiToRaw('0.000001', 6)).toBe(1n)
    expect(uiToRaw('2', 0)).toBe(2n)
    expect(() => uiToRaw('abc', 6)).toThrow()
  })
  it('shortAddr', () => {
    expect(shortAddr('So11111111111111111111111111111111111111112')).toBe('So11…1112')
  })
  it('formatUsd', () => {
    expect(formatUsd(null)).toBe('—')
    expect(formatUsd(1234.5)).toBe('$1,234.50')
    expect(formatUsd(0.001)).toBe('<$0.01')
  })
})
