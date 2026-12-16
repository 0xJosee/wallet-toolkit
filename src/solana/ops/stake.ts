import { PublicKey, StakeProgram } from '@solana/web3.js'
import type { Action, ActionKind } from '@/solana/types'
import type { StakeRow } from '@/solana/scan/types'
import { lamportsToSol, shortAddr } from '@/lib/format'

function parseOwner(owner: string, code: string): PublicKey {
  try {
    return new PublicKey(owner)
  } catch {
    throw new Error(code)
  }
}

function build(kind: ActionKind, owner: string, s: StakeRow, ix: Action['instructions'], reclaim: bigint): Action {
  return {
    id: `${kind}:${owner}:${s.address}`,
    kind,
    owner,
    target: s.address,
    label: `Stake ${shortAddr(s.address)} · ${lamportsToSol(s.lamports)} SOL`,
    instructions: ix,
    reclaimLamports: reclaim,
    reclaimIsEstimate: false,
  }
}

export function withdrawStakeAction(owner: string, s: StakeRow): Action {
  if (!s.canWithdraw || s.withdrawer !== owner) throw new Error('not_withdrawable')
  const ownerKey = parseOwner(owner, 'not_withdrawable')
  if (s.lamports > BigInt(Number.MAX_SAFE_INTEGER)) throw new Error('amount_too_large')
  const tx = StakeProgram.withdraw({
    stakePubkey: new PublicKey(s.address),
    authorizedPubkey: ownerKey,
    toPubkey: ownerKey,
    lamports: Number(s.lamports),
  })
  return build('stake-withdraw', owner, s, tx.instructions, s.lamports)
}

export function deactivateStakeAction(owner: string, s: StakeRow): Action {
  if (!s.canDeactivate || s.staker !== owner) throw new Error('not_deactivatable')
  const ownerKey = parseOwner(owner, 'not_deactivatable')
  const tx = StakeProgram.deactivate({ stakePubkey: new PublicKey(s.address), authorizedPubkey: ownerKey })
  return build('stake-deactivate', owner, s, tx.instructions, 0n)
}
