import {
  ComputeBudgetProgram,
  PACKET_DATA_SIZE,
  TransactionMessage,
  VersionedTransaction,
  type PublicKey,
  type TransactionInstruction,
} from '@solana/web3.js'
import type { Action } from '@/solana/types'

export const MAX_CU = 1_400_000
const PLACEHOLDER_BLOCKHASH = '11111111111111111111111111111111'
const PLACEHOLDER_MICRO_LAMPORTS = 1

/** Unsigned v0 transaction: [setComputeUnitLimit, setComputeUnitPrice, ...instructions]. */
export function compileTx(
  feePayer: PublicKey,
  blockhash: string,
  instructions: TransactionInstruction[],
  cuLimit: number,
  microLamports: number,
): VersionedTransaction {
  const msg = new TransactionMessage({
    payerKey: feePayer,
    recentBlockhash: blockhash,
    instructions: [
      ComputeBudgetProgram.setComputeUnitLimit({ units: cuLimit }),
      ComputeBudgetProgram.setComputeUnitPrice({ microLamports }),
      ...instructions,
    ],
  }).compileToV0Message()
  return new VersionedTransaction(msg)
}

/**
 * Wire size of a transaction (unsigned ones carry zero-filled signature slots of the right count).
 * web3.js throws when the message itself overflows the packet buffer; that counts as "too large".
 */
export function wireSize(build: () => VersionedTransaction): number {
  try {
    return build().serialize().length
  } catch {
    return Infinity
  }
}

function fits(actions: Action[], feePayer: PublicKey): boolean {
  const size = wireSize(() =>
    compileTx(
      feePayer,
      PLACEHOLDER_BLOCKHASH,
      actions.flatMap((a) => a.instructions),
      MAX_CU,
      PLACEHOLDER_MICRO_LAMPORTS,
    ),
  )
  return size <= PACKET_DATA_SIZE
}

/**
 * Greedy packing in input order: an action joins the current group while the resulting v0
 * transaction (with both ComputeBudget instructions) stays within 1232 bytes. An action that does
 * not fit even alone becomes its own group; building/simulating it later reports the failure.
 */
export function packActions(actions: Action[], feePayer: PublicKey): Action[][] {
  const groups: Action[][] = []
  let cur: Action[] = []
  for (const action of actions) {
    const candidate = [...cur, action]
    if (cur.length === 0 || fits(candidate, feePayer)) {
      cur = candidate
    } else {
      groups.push(cur)
      cur = [action]
    }
  }
  if (cur.length > 0) groups.push(cur)
  return groups
}
