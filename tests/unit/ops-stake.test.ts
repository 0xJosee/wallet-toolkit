import { describe, expect, it } from 'vitest'
import { Keypair, StakeInstruction, StakeProgram } from '@solana/web3.js'
import { deactivateStakeAction, withdrawStakeAction } from '@/solana/ops/stake'
import type { StakeRow } from '@/solana/scan/types'

const owner = Keypair.generate().publicKey.toBase58()
const stakeAddr = Keypair.generate().publicKey.toBase58()

const row = (o: Partial<StakeRow> = {}): StakeRow => ({
  address: stakeAddr,
  lamports: 2_282_881n,
  status: 'inactive',
  staker: owner,
  withdrawer: owner,
  locked: false,
  canWithdraw: true,
  canDeactivate: false,
  ...o,
})

describe('withdrawStakeAction', () => {
  it('builds a stake withdraw of the full amount to owner', () => {
    const s = row()
    const a = withdrawStakeAction(owner, s)
    expect(a.kind).toBe('stake-withdraw')
    expect(a.id).toBe(`stake-withdraw:${owner}:${stakeAddr}`)
    expect(a.target).toBe(stakeAddr)
    expect(a.reclaimLamports).toBe(s.lamports)
    expect(a.reclaimIsEstimate).toBe(false)
    expect(a.burn).toBeUndefined()
    expect(a.instructions).toHaveLength(1)
    const ix = a.instructions[0]
    expect(ix.programId.equals(StakeProgram.programId)).toBe(true)
    expect(StakeInstruction.decodeInstructionType(ix)).toBe('Withdraw')
    const d = StakeInstruction.decodeWithdraw(ix)
    expect(BigInt(d.lamports)).toBe(s.lamports)
    expect(d.toPubkey.toBase58()).toBe(owner)
    expect(d.authorizedPubkey.toBase58()).toBe(owner)
    expect(d.stakePubkey.toBase58()).toBe(stakeAddr)
  })

  it('throws when not withdrawable', () => {
    expect(() => withdrawStakeAction(owner, row({ canWithdraw: false }))).toThrow('not_withdrawable')
  })

  it('throws when withdrawer is not the owner', () => {
    const other = Keypair.generate().publicKey.toBase58()
    expect(() => withdrawStakeAction(owner, row({ withdrawer: other }))).toThrow('not_withdrawable')
  })

  it('throws for invalid owner and oversized amounts', () => {
    expect(() => withdrawStakeAction('nope', row({ withdrawer: 'nope' }))).toThrow()
    expect(() => withdrawStakeAction(owner, row({ lamports: BigInt(Number.MAX_SAFE_INTEGER) + 1n }))).toThrow('amount_too_large')
  })
})

describe('deactivateStakeAction', () => {
  it('builds a deactivate instruction signed by owner', () => {
    const s = row({ status: 'active', canWithdraw: false, canDeactivate: true })
    const a = deactivateStakeAction(owner, s)
    expect(a.kind).toBe('stake-deactivate')
    expect(a.id).toBe(`stake-deactivate:${owner}:${stakeAddr}`)
    expect(a.reclaimLamports).toBe(0n)
    expect(a.reclaimIsEstimate).toBe(false)
    expect(a.instructions).toHaveLength(1)
    const ix = a.instructions[0]
    expect(ix.programId.equals(StakeProgram.programId)).toBe(true)
    expect(StakeInstruction.decodeInstructionType(ix)).toBe('Deactivate')
    const d = StakeInstruction.decodeDeactivate(ix)
    expect(d.authorizedPubkey.toBase58()).toBe(owner)
    expect(d.stakePubkey.toBase58()).toBe(stakeAddr)
  })

  it('throws when not deactivatable', () => {
    expect(() => deactivateStakeAction(owner, row({ canDeactivate: false }))).toThrow('not_deactivatable')
  })

  it('throws when staker is not the owner', () => {
    const other = Keypair.generate().publicKey.toBase58()
    expect(() => deactivateStakeAction(owner, row({ canDeactivate: true, staker: other }))).toThrow('not_deactivatable')
  })
})
