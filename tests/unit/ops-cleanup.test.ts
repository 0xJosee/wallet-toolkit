import { describe, expect, it } from 'vitest'
import { Keypair } from '@solana/web3.js'
import {
  TOKEN_2022_PROGRAM_ID,
  TOKEN_PROGRAM_ID,
  decodeBurnCheckedInstruction,
  decodeCloseAccountInstruction,
  decodeRevokeInstruction,
} from '@solana/spl-token'
import { burnCloseAction, closeEmptyAction, revokeDelegateAction, unwrapWsolAction } from '@/solana/ops/cleanup'
import type { ClassifiedToken } from '@/solana/scan/types'

const OWNER = Keypair.generate().publicKey.toBase58()
const ACCOUNT = Keypair.generate().publicKey.toBase58()
const MINT = Keypair.generate().publicKey.toBase58()
const DELEGATE = Keypair.generate().publicKey.toBase58()

const tok = (o: Partial<ClassifiedToken> = {}): ClassifiedToken => ({
  address: ACCOUNT, owner: OWNER, mint: MINT, program: 'spl', rawAmount: 0n, decimals: 6,
  uiAmount: '0', state: 'initialized', delegate: null, withheldAmount: 0n, rentLamports: 2039280n, isNative: false,
  category: 'empty', usdPrice: null, usdValue: null, meta: null, ...o,
})

describe('closeEmptyAction', () => {
  it('closes an SPL empty account to the owner', () => {
    const a = closeEmptyAction(tok())
    expect(a.id).toBe(`close-empty:${OWNER}:${ACCOUNT}`)
    expect(a.kind).toBe('close-empty')
    expect(a.instructions).toHaveLength(1)
    expect(a.reclaimLamports).toBe(2039280n)
    expect(a.reclaimIsEstimate).toBe(false)
    expect(a.instructions[0].programId.equals(TOKEN_PROGRAM_ID)).toBe(true)
  })
  it('harvests withheld Token-2022 fees before closing', () => {
    const a = closeEmptyAction(tok({ category: 'empty', program: 'token2022', withheldAmount: 5n }))
    expect(a.instructions).toHaveLength(2)
    expect(a.instructions[1].programId.equals(TOKEN_2022_PROGRAM_ID)).toBe(true)
    expect(decodeCloseAccountInstruction(a.instructions[1], TOKEN_2022_PROGRAM_ID).keys.destination.pubkey.toBase58()).toBe(OWNER)
  })
  it('refuses non-empty accounts', () => {
    expect(() => closeEmptyAction(tok({ category: 'dust', rawAmount: 10n }))).toThrow()
    expect(() => closeEmptyAction(tok({ category: 'empty', rawAmount: 10n }))).toThrow()
  })
})

describe('burnCloseAction', () => {
  it('burns the full balance then closes', () => {
    const b = burnCloseAction(tok({ category: 'unpriced', rawAmount: 123n, decimals: 2, uiAmount: '1.23' }), 1)
    expect(b.instructions).toHaveLength(2)
    expect(decodeBurnCheckedInstruction(b.instructions[0]).data).toMatchObject({ amount: 123n, decimals: 2 })
    expect(b.burn!.requiresTypedConfirm).toBe(false)
    expect(b.reclaimIsEstimate).toBe(false)
  })
  it('requires typed confirm at or above the dust threshold', () => {
    expect(burnCloseAction(tok({ category: 'valuable', rawAmount: 5n, usdValue: 5 }), 1).burn!.requiresTypedConfirm).toBe(true)
    expect(burnCloseAction(tok({ category: 'dust', rawAmount: 5n, usdValue: 0.5 }), 1).burn!.requiresTypedConfirm).toBe(false)
  })
  it('puts harvest first for Token-2022 with withheld fees', () => {
    const b = burnCloseAction(tok({ category: 'sus', program: 'token2022', rawAmount: 7n, withheldAmount: 3n }), 1)
    expect(b.instructions).toHaveLength(3)
    expect(b.instructions[1].programId.equals(TOKEN_2022_PROGRAM_ID)).toBe(true)
    expect(decodeBurnCheckedInstruction(b.instructions[1], TOKEN_2022_PROGRAM_ID).data.amount).toBe(7n)
  })
  it('refuses forbidden categories and frozen state', () => {
    for (const category of ['frozen', 'nft', 'wsol', 'empty'] as const)
      expect(() => burnCloseAction(tok({ category, rawAmount: 5n }), 1)).toThrow()
    expect(() => burnCloseAction(tok({ category: 'sus', rawAmount: 5n, state: 'frozen' }), 1)).toThrow()
  })
})

describe('unwrapWsolAction', () => {
  it('closes a wsol account', () => {
    const a = unwrapWsolAction(tok({ category: 'wsol', isNative: true, rawAmount: 1000n, rentLamports: 3000000n }))
    expect(a.kind).toBe('unwrap-wsol')
    expect(a.instructions).toHaveLength(1)
    expect(a.reclaimLamports).toBe(3000000n)
  })
  it('refuses other categories', () => {
    expect(() => unwrapWsolAction(tok({ category: 'dust' }))).toThrow()
  })
})

describe('revokeDelegateAction', () => {
  it('revokes a delegation', () => {
    const a = revokeDelegateAction(tok({ category: 'dust', delegate: DELEGATE, rawAmount: 1n }))
    expect(a.kind).toBe('revoke-delegate')
    expect(a.reclaimLamports).toBe(0n)
    expect(decodeRevokeInstruction(a.instructions[0]).keys.owner.pubkey.toBase58()).toBe(OWNER)
  })
  it('refuses nft, no delegate, and frozen accounts', () => {
    expect(() => revokeDelegateAction(tok({ category: 'nft', delegate: DELEGATE }))).toThrow()
    expect(() => revokeDelegateAction(tok({ category: 'dust', delegate: null }))).toThrow()
    expect(() => revokeDelegateAction(tok({ category: 'frozen', delegate: DELEGATE, state: 'frozen' }))).toThrow()
  })
})
