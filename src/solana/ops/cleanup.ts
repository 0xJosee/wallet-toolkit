import { PublicKey, type TransactionInstruction } from '@solana/web3.js'
import {
  TOKEN_2022_PROGRAM_ID,
  TOKEN_PROGRAM_ID,
  createBurnCheckedInstruction,
  createCloseAccountInstruction,
  createHarvestWithheldTokensToMintInstruction,
  createRevokeInstruction,
} from '@solana/spl-token'
import type { Action, ActionKind } from '@/solana/types'
import type { ClassifiedToken } from '@/solana/scan/types'
import { formatUsd, shortAddr } from '@/lib/format'

const programOf = (t: ClassifiedToken) => (t.program === 'token2022' ? TOKEN_2022_PROGRAM_ID : TOKEN_PROGRAM_ID)

function label(t: ClassifiedToken): string {
  const base = `${t.meta?.symbol ?? shortAddr(t.mint)} · ${t.uiAmount}`
  return t.usdValue !== null ? `${base} (${formatUsd(t.usdValue)})` : base
}

function base(t: ClassifiedToken, kind: ActionKind, instructions: TransactionInstruction[], reclaimLamports: bigint): Action {
  return {
    id: `${kind}:${t.owner}:${t.address}`,
    kind,
    owner: t.owner,
    target: t.address,
    label: label(t),
    instructions,
    reclaimLamports,
    reclaimIsEstimate: false,
  }
}

/** Token-2022 accounts with withheld fees cannot be closed until harvested. */
function harvestIfNeeded(t: ClassifiedToken): TransactionInstruction[] {
  if (t.program !== 'token2022' || t.withheldAmount <= 0n) return []
  return [createHarvestWithheldTokensToMintInstruction(new PublicKey(t.mint), [new PublicKey(t.address)], TOKEN_2022_PROGRAM_ID)]
}

function closeIx(t: ClassifiedToken): TransactionInstruction {
  const owner = new PublicKey(t.owner)
  return createCloseAccountInstruction(new PublicKey(t.address), owner, owner, [], programOf(t))
}

export function closeEmptyAction(t: ClassifiedToken): Action {
  if (t.category !== 'empty' || t.rawAmount !== 0n) throw new Error('not_empty')
  return base(t, 'close-empty', [...harvestIfNeeded(t), closeIx(t)], t.rentLamports)
}

export function burnCloseAction(t: ClassifiedToken, dustUsd: number): Action {
  if (['wsol', 'nft', 'frozen', 'empty'].includes(t.category) || t.state === 'frozen' || t.rawAmount <= 0n) {
    throw new Error('not_burnable')
  }
  const owner = new PublicKey(t.owner)
  const burn = createBurnCheckedInstruction(
    new PublicKey(t.address), new PublicKey(t.mint), owner, t.rawAmount, t.decimals, [], programOf(t),
  )
  const action = base(t, 'burn-close', [...harvestIfNeeded(t), burn, closeIx(t)], t.rentLamports)
  action.burn = {
    mint: t.mint,
    uiAmount: t.uiAmount,
    usdValue: t.usdValue,
    requiresTypedConfirm: t.usdValue !== null && t.usdValue >= dustUsd,
  }
  return action
}

export function unwrapWsolAction(t: ClassifiedToken): Action {
  if (t.category !== 'wsol') throw new Error('not_wsol')
  return base(t, 'unwrap-wsol', [closeIx(t)], t.rentLamports)
}

export function revokeDelegateAction(t: ClassifiedToken): Action {
  if (t.delegate === null || t.category === 'nft' || t.state === 'frozen') throw new Error('not_revocable')
  const ix = createRevokeInstruction(new PublicKey(t.address), new PublicKey(t.owner), [], programOf(t))
  return base(t, 'revoke-delegate', [ix], 0n)
}
