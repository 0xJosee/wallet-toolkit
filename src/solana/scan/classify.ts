import type { TokenMeta } from '@/solana/jupiter'
import type { NftRow, StakeRow, TokenAccountRow, TokenCategory } from './types'

const U64_MAX = 18446744073709551615n

export interface DasAssetLike {
  interface?: string
  compression?: { compressed?: boolean }
  supply?: { edition_number?: number | string | null }
}

export function nftStandard(asset: DasAssetLike): NftRow['standard'] {
  if (asset.compression?.compressed) return 'cnft'
  if (asset.interface === 'MplCoreAsset') return 'core'
  if (asset.interface === 'ProgrammableNFT') return 'pnft'
  const ed = asset.supply?.edition_number
  if (ed !== undefined && ed !== null) return 'edition'
  return 'nft'
}

export function isNftBurnable(standard: NftRow['standard']): boolean {
  return standard === 'nft' || standard === 'pnft' || standard === 'core'
}

/** Spam candidates: burnable, and either no collection or a collection known to be unverified. Unknown (null) verification is never a candidate. */
export function isNftCandidate(n: NftRow): boolean {
  return n.burnable && isNftBurnable(n.standard) && (n.collection === null || n.collectionVerified === false)
}

export function classifyToken(
  row: TokenAccountRow,
  price: number | null,
  meta: TokenMeta | null,
  nftMints: Set<string>,
  dustUsd: number,
): TokenCategory {
  if (row.isNative) return 'wsol'
  if (nftMints.has(row.mint)) return 'nft'
  if (row.state === 'frozen') return 'frozen'
  if (row.rawAmount === 0n) return 'empty'
  if (meta?.isSus) return 'sus'
  if (price === null) return 'unpriced'
  const value = price * (Number(row.rawAmount) / 10 ** row.decimals)
  return value < dustUsd ? 'dust' : 'valuable'
}

export interface ParsedStake {
  type: string
  info: {
    meta: {
      authorized: { staker: string; withdrawer: string }
      lockup: { unixTimestamp: number; epoch: number; custodian: string }
    }
    stake?: { delegation: { activationEpoch: string; deactivationEpoch: string } }
  }
}

export function stakeStatus(
  parsed: ParsedStake,
  currentEpoch: number,
  nowSec: number,
  owner: string,
): Pick<StakeRow, 'status' | 'locked' | 'canWithdraw' | 'canDeactivate'> {
  const d = parsed.info.stake?.delegation
  let status: StakeRow['status']
  if (!d) status = 'inactive'
  else {
    const deact = BigInt(d.deactivationEpoch)
    const cur = BigInt(currentEpoch)
    if (deact === U64_MAX) status = BigInt(d.activationEpoch) >= cur ? 'activating' : 'active'
    else if (deact < cur) status = 'inactive'
    else status = 'deactivating'
  }
  const { lockup, authorized } = parsed.info.meta
  const locked = (lockup.unixTimestamp > nowSec || lockup.epoch > currentEpoch) && lockup.custodian !== owner
  return {
    status,
    locked,
    canWithdraw: status === 'inactive' && !locked,
    canDeactivate: (status === 'active' || status === 'activating') && authorized.staker === owner,
  }
}
