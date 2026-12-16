import { createCloseAccountInstruction } from '@solana/spl-token'
import {
  ComputeBudgetProgram,
  Keypair,
  PublicKey,
  TransactionInstruction,
  TransactionMessage,
  VersionedTransaction,
} from '@solana/web3.js'
import { describe, expect, it } from 'vitest'
import { packActions } from '@/solana/tx/pack'
import type { Action } from '@/solana/types'

const owner = Keypair.generate().publicKey

function closeAction(o: PublicKey = owner): Action {
  const account = Keypair.generate().publicKey
  return {
    id: `close-empty:${o.toBase58()}:${account.toBase58()}`,
    kind: 'close-empty',
    owner: o.toBase58(),
    target: account.toBase58(),
    label: 'Close empty account',
    instructions: [createCloseAccountInstruction(account, o, o)],
    reclaimLamports: 2_039_280n,
    reclaimIsEstimate: false,
  }
}

function hugeAction(dataBytes: number): Action {
  const target = Keypair.generate().publicKey
  return {
    id: `burn-nft:${owner.toBase58()}:${target.toBase58()}`,
    kind: 'burn-nft',
    owner: owner.toBase58(),
    target: target.toBase58(),
    label: 'Huge',
    instructions: [
      new TransactionInstruction({
        programId: Keypair.generate().publicKey,
        keys: [{ pubkey: owner, isSigner: true, isWritable: true }],
        data: Buffer.alloc(dataBytes),
      }),
    ],
    reclaimLamports: 0n,
    reclaimIsEstimate: true,
  }
}

/** Independent size measurement: v0 tx with the 2 placeholder ComputeBudget ixs; Infinity if it cannot serialize. */
function txSize(group: Action[], payer: PublicKey): number {
  try {
    const msg = new TransactionMessage({
      payerKey: payer,
      recentBlockhash: '11111111111111111111111111111111',
      instructions: [
        ComputeBudgetProgram.setComputeUnitLimit({ units: 1_400_000 }),
        ComputeBudgetProgram.setComputeUnitPrice({ microLamports: 1 }),
        ...group.flatMap((a) => a.instructions),
      ],
    }).compileToV0Message()
    return new VersionedTransaction(msg).serialize().length
  } catch {
    return Infinity
  }
}

describe('packActions', () => {
  it('packs 40 closes into several groups, each ≤ 1232 bytes, greedily and in order', () => {
    const actions = Array.from({ length: 40 }, () => closeAction())
    const groups = packActions(actions, owner)
    expect(groups.length).toBeGreaterThan(1)
    for (const g of groups) {
      expect(g.length).toBeGreaterThan(0)
      expect(txSize(g, owner)).toBeLessThanOrEqual(1232)
    }
    // greedy: the next action would not have fit into the previous group
    for (let i = 0; i < groups.length - 1; i++) {
      expect(txSize([...groups[i], groups[i + 1][0]], owner)).toBeGreaterThan(1232)
    }
    expect(groups.flat()).toEqual(actions)
  })

  it('accounts for a separate fee payer (extra signature and key)', () => {
    const sponsor = Keypair.generate().publicKey
    const actions = Array.from({ length: 40 }, () => closeAction())
    const groups = packActions(actions, sponsor)
    for (const g of groups) expect(txSize(g, sponsor)).toBeLessThanOrEqual(1232)
    expect(groups.flat()).toEqual(actions)
    expect(groups[0].length).toBeLessThan(packActions(actions, owner)[0].length)
  })

  it('gives an action that alone does not fit its own group (no infinite loop)', () => {
    const a = closeAction()
    const tooBig = hugeAction(1050) // serializes, but > 1232 bytes
    const wayTooBig = hugeAction(3000) // cannot even serialize
    const b = closeAction()
    expect(txSize([tooBig], owner)).toBeGreaterThan(1232)
    const groups = packActions([a, tooBig, wayTooBig, b], owner)
    expect(groups).toEqual([[a], [tooBig], [wayTooBig], [b]])
  })

  it('returns no groups for no actions', () => {
    expect(packActions([], owner)).toEqual([])
  })
})
