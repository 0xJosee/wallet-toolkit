import { describe, expect, it } from 'vitest'
import { classifyToken, isNftCandidate, nftStandard, stakeStatus } from '@/solana/scan/classify'
import type { NftRow, TokenAccountRow } from '@/solana/scan/types'
import type { TokenMeta } from '@/solana/jupiter'

const base: TokenAccountRow = {
  address: 'A', owner: 'O', mint: 'M', program: 'spl', rawAmount: 0n, decimals: 6,
  uiAmount: '0', state: 'initialized', delegate: null, withheldAmount: 0n, rentLamports: 1n, isNative: false,
}
const meta: TokenMeta = { mint: 'M', symbol: 'X', name: 'X', icon: null, isSus: false, isVerified: false }
const nft: NftRow = {
  id: 'N', owner: 'O', name: 'n', image: null, standard: 'nft', collection: null,
  collectionVerified: null, tokenAccount: null, burnable: true, reclaimEstLamports: 1n,
}
const owner = 'OwnerAddr'
const now = 1_700_000_000
const delegated = (o: { activationEpoch?: string; deactivationEpoch?: string; lockupUnix?: number; custodian?: string } = {}) => ({
  type: 'delegated',
  info: {
    meta: {
      authorized: { staker: owner, withdrawer: owner },
      lockup: { unixTimestamp: o.lockupUnix ?? 0, epoch: 0, custodian: o.custodian ?? owner },
    },
    stake: { delegation: { activationEpoch: o.activationEpoch ?? '10', deactivationEpoch: o.deactivationEpoch ?? '18446744073709551615' } },
  },
})

describe('classifyToken', () => {
  it('follows the rule order', () => {
    expect(classifyToken({ ...base, isNative: true }, null, null, new Set(), 1)).toBe('wsol')
    expect(classifyToken({ ...base, decimals: 0, rawAmount: 1n, state: 'frozen' }, null, null, new Set(['M']), 1)).toBe('nft')
    expect(classifyToken({ ...base, rawAmount: 1n }, null, null, new Set(['M']), 1)).toBe('nft')
    expect(classifyToken({ ...base, state: 'frozen' }, null, null, new Set(), 1)).toBe('frozen')
    expect(classifyToken(base, null, null, new Set(), 1)).toBe('empty')
    expect(classifyToken({ ...base, rawAmount: 5_000_000n }, 100, { ...meta, isSus: true }, new Set(), 1)).toBe('sus')
    expect(classifyToken({ ...base, rawAmount: 5_000_000n }, null, null, new Set(), 1)).toBe('unpriced')
    expect(classifyToken({ ...base, rawAmount: 500_000n }, 1, null, new Set(), 1)).toBe('dust')
    expect(classifyToken({ ...base, rawAmount: 2_000_000n }, 1, null, new Set(), 1)).toBe('valuable')
  })
})

describe('nftStandard / isNftCandidate', () => {
  it('maps DAS assets', () => {
    expect(nftStandard({ interface: 'V1_NFT', compression: { compressed: true } })).toBe('cnft')
    expect(nftStandard({ interface: 'MplCoreAsset' })).toBe('core')
    expect(nftStandard({ interface: 'ProgrammableNFT' })).toBe('pnft')
    expect(nftStandard({ interface: 'V1_NFT', supply: { edition_number: 3 } })).toBe('edition')
    expect(nftStandard({ interface: 'V1_NFT' })).toBe('nft')
  })
  it('only unverified-or-no-collection burnable NFTs are candidates', () => {
    expect(isNftCandidate({ ...nft, collection: null, collectionVerified: null })).toBe(true)
    expect(isNftCandidate({ ...nft, collection: 'C', collectionVerified: false })).toBe(true)
    expect(isNftCandidate({ ...nft, collection: 'C', collectionVerified: null })).toBe(false)
    expect(isNftCandidate({ ...nft, collection: 'C', collectionVerified: true })).toBe(false)
    expect(isNftCandidate({ ...nft, standard: 'cnft', collection: null })).toBe(false)
    expect(isNftCandidate({ ...nft, standard: 'edition', burnable: false })).toBe(false)
  })
})

describe('stakeStatus', () => {
  it('derives status and permissions', () => {
    expect(stakeStatus(delegated({ deactivationEpoch: '100' }), 101, now, owner)).toMatchObject({ status: 'inactive', canWithdraw: true })
    expect(stakeStatus(delegated({ deactivationEpoch: '101' }), 101, now, owner)).toMatchObject({ status: 'deactivating', canWithdraw: false })
    expect(stakeStatus(delegated({ lockupUnix: now + 1000, custodian: 'X' }), 200, now, owner)).toMatchObject({ locked: true, canWithdraw: false })
    expect(stakeStatus(delegated({ deactivationEpoch: '100', lockupUnix: now + 1000 }), 200, now, owner)).toMatchObject({ locked: false, canWithdraw: true })
    expect(stakeStatus(delegated({ activationEpoch: '200' }), 200, now, owner)).toMatchObject({ status: 'activating', canDeactivate: true })
    expect(stakeStatus(delegated(), 200, now, owner)).toMatchObject({ status: 'active', canDeactivate: true })
    expect(stakeStatus(delegated(), 200, now, 'other')).toMatchObject({ canDeactivate: false })
    expect(stakeStatus({ type: 'initialized', info: { meta: delegated().info.meta } }, 200, now, owner)).toMatchObject({ status: 'inactive', canWithdraw: true })
  })
})
