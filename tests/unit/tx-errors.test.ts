import { describe, expect, it } from 'vitest'
import { en } from '@/lib/i18n'
import { humanizeSimError } from '@/solana/tx/errors'

const txErrTexts = new Set(
  Object.entries(en)
    .filter(([k]) => k.startsWith('tx.err.'))
    .map(([, v]) => v as string),
)

describe('humanizeSimError', () => {
  it('maps rent, insufficient funds and missing fee SOL', () => {
    expect(humanizeSimError('InsufficientFundsForRent', [])).toMatch(
      /would be left with less SOL than the minimum/i,
    )
    expect(humanizeSimError('{"InsufficientFundsForRent":{"account_index":2}}', [])).toMatch(
      /would be left with less SOL than the minimum/i,
    )
    expect(humanizeSimError('{"InstructionError":[0,{"Custom":1}]}', [])).toMatch(/insufficient/i)
    expect(humanizeSimError('{"InstructionError":[3,{"Custom":1}]}', [])).toMatch(/insufficient/i)
    expect(humanizeSimError('AccountNotFound', [])).toMatch(/needs SOL for fees/i)
    expect(humanizeSimError('InsufficientFundsForFee', [])).toMatch(/needs SOL for fees/i)
  })

  it('maps an expired blockhash to try again', () => {
    expect(humanizeSimError('BlockhashNotFound', [])).toMatch(/expired.*try again/i)
  })

  it('treats Custom:1 as insufficient funds only when it comes from a token or system program', () => {
    const tokenLogs = [
      'Program TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA invoke [1]',
      'Program log: Error: insufficient funds',
      'Program TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA failed: custom program error: 0x1',
    ]
    expect(humanizeSimError('{"InstructionError":[1,{"Custom":1}]}', tokenLogs)).toMatch(/insufficient/i)
    const stakeLogs = [
      'Program Stake11111111111111111111111111111111111111 invoke [1]',
      'Program Stake11111111111111111111111111111111111111 failed: custom program error: 0x1',
    ]
    expect(humanizeSimError('{"InstructionError":[0,{"Custom":1}]}', stakeLogs)).toBe(en['tx.err.generic'])
    // Custom 10/11 are different token errors, not "insufficient funds"
    expect(humanizeSimError('{"InstructionError":[0,{"Custom":11}]}', [])).toBe(en['tx.err.generic'])
  })

  it('falls back to a generic message that never dumps raw logs or the raw error', () => {
    const logs = ['Program log: secret-looking detail 0xdeadbeef', 'Program XYZ failed']
    const out = humanizeSimError('{"InstructionError":[2,{"Custom":6001}]}', logs)
    expect(out).toBe(en['tx.err.generic'])
    expect(out).not.toContain('0xdeadbeef')
    expect(out).not.toContain('6001')
  })

  it('maps pipeline error codes and is idempotent on its own output', () => {
    for (const code of [
      'no_signer',
      'rejected',
      'expired',
      'outcome_unknown',
      'network',
      'tx_too_large',
      'modified_by_wallet',
      'bad_signature',
    ]) {
      const text = humanizeSimError(code, [])
      expect(text).not.toBe(en['tx.err.generic'])
      expect(txErrTexts.has(text)).toBe(true)
    }
    for (const text of txErrTexts) expect(humanizeSimError(text, [])).toBe(text)
  })

  it('only ever returns strings from en.ts', () => {
    for (const e of ['', 'weird', '{"InstructionError":[0,"InvalidAccountData"]}', 'AccountNotFound']) {
      expect(txErrTexts.has(humanizeSimError(e, ['x']))).toBe(true)
    }
  })
})
