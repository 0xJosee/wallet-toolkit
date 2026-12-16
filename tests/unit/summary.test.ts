import { describe, expect, it } from 'vitest'
import { computeSummary } from '@/components/summary/summary'
import { DEFAULT_SETTINGS } from '@/lib/settings'
import type { ClassifiedToken, NftRow, StakeRow, TokenCategory, WalletScan } from '@/solana/scan/types'

const RENT = 2_039_280n

const tok = (
  owner: string,
  category: TokenCategory,
  o: Partial<ClassifiedToken> = {},
): ClassifiedToken => ({
  address: `${owner}-${category}-${o.mint ?? 'm'}`,
  owner,
  mint: 'M',
  program: 'spl',
  rawAmount: 1_000_000n,
  decimals: 6,
  uiAmount: '1',
  state: 'initialized',
  delegate: null,
  withheldAmount: 0n,
  rentLamports: RENT,
  isNative: false,
  category,
  usdPrice: null,
  usdValue: null,
  meta: null,
  ...o,
})

const nft = (o: Partial<NftRow>): NftRow => ({
  id: 'N',
  owner: 'A',
  name: 'n',
  image: null,
  standard: 'nft',
  collection: null,
  collectionVerified: null,
  tokenAccount: null,
  burnable: true,
  reclaimEstLamports: 0n,
  ...o,
})

const stake = (o: Partial<StakeRow>): StakeRow => ({
  address: 'S',
  lamports: 1_000_000_000n,
  status: 'inactive',
  staker: 'A',
  withdrawer: 'A',
  locked: false,
  canWithdraw: true,
  canDeactivate: false,
  ...o,
})

const scan = (owner: string, o: Partial<WalletScan> = {}): WalletScan => ({
  owner,
  solLamports: 0n,
  tokens: [],
  nfts: [],
  stakes: [],
  dasAvailable: true,
  scannedAt: 0,
  ...o,
})

describe('computeSummary', () => {
  it('sums every wallet', () => {
    const a = [
      tok('A', 'empty', { rawAmount: 0n }),
      tok('A', 'wsol', { isNative: true, rawAmount: 5_000_000n, rentLamports: RENT + 5_000_000n }),
      tok('A', 'dust', { usdPrice: 0.2, usdValue: 0.4, delegate: 'D1' }),
      tok('A', 'valuable', { usdPrice: 5, usdValue: 5 }),
      tok('A', 'unpriced'),
      tok('A', 'sus', { usdPrice: 0.1, usdValue: 0.1 }),
      tok('A', 'frozen', { rawAmount: 0n }),
      tok('A', 'nft', { decimals: 0, rawAmount: 1n }),
    ]
    const b = [tok('B', 'empty', { rawAmount: 0n }), tok('B', 'dust', { usdPrice: 0.25, usdValue: 0.25 })]
    const classified = new Map([
      ['A', a],
      ['B', b],
    ])
    const scans = new Map([
      [
        'A',
        scan('A', {
          tokens: a,
          nfts: [
            nft({ id: 'free' }),
            nft({ id: 'verified', collection: 'C', collectionVerified: true }),
            nft({ id: 'unverified', collection: 'C', collectionVerified: false, standard: 'core' }),
            nft({ id: 'unknown', collection: 'C', collectionVerified: null }),
            nft({ id: 'compressed', standard: 'cnft', burnable: false }),
          ],
          stakes: [stake({ lamports: 2_000_000_000n }), stake({ canWithdraw: false, status: 'active' })],
        }),
      ],
      ['B', scan('B', { tokens: b.map((t) => ({ ...t, delegate: 'D2' })), stakes: [stake({ lamports: 500n })] })],
    ])

    expect(computeSummary(classified, scans, DEFAULT_SETTINGS)).toEqual({
      // Rent of empty and wSOL accounts only (R1), never the wrapped balance: A empty + A wSOL + B empty.
      reclaimableLamports: RENT * 3n,
      dustUsd: expect.closeTo(0.65, 10),
      dustCount: 2,
      burnableNfts: 2,
      delegations: 3,
      withdrawableStakeLamports: 2_000_000_500n,
      walletsWithoutNftData: 0,
    })
  })

  it('is all zeros when nothing was scanned', () => {
    expect(computeSummary(new Map(), new Map(), DEFAULT_SETTINGS)).toEqual({
      reclaimableLamports: 0n,
      dustUsd: 0,
      dustCount: 0,
      burnableNfts: 0,
      delegations: 0,
      withdrawableStakeLamports: 0n,
      walletsWithoutNftData: 0,
    })
  })

  it('counts only the rent of a wSOL account, not the SOL wrapped in it', () => {
    const wrapped = 50_000_000_000n
    const tokens = [tok('A', 'wsol', { isNative: true, decimals: 9, rawAmount: wrapped, rentLamports: RENT + wrapped })]
    const r = computeSummary(new Map([['A', tokens]]), new Map([['A', scan('A', { tokens })]]), DEFAULT_SETTINGS)
    expect(r.reclaimableLamports).toBe(RENT)
  })

  it('counts wallets whose NFT data is unavailable', () => {
    const scans = new Map([
      ['A', scan('A', { dasAvailable: false })],
      ['B', scan('B', { nfts: [nft({})] })],
      ['C', scan('C', { dasAvailable: false })],
    ])
    expect(computeSummary(new Map(), scans, DEFAULT_SETTINGS)).toMatchObject({ walletsWithoutNftData: 2, burnableNfts: 1 })
  })

  it('counts NFTs, delegations and stake even when prices failed to load', () => {
    const tokens = [tok('A', 'empty', { rawAmount: 0n, delegate: 'D' })]
    const scans = new Map([['A', scan('A', { tokens, nfts: [nft({})], stakes: [stake({})] })]])
    expect(computeSummary(new Map(), scans, DEFAULT_SETTINGS)).toMatchObject({
      reclaimableLamports: 0n,
      dustCount: 0,
      burnableNfts: 1,
      delegations: 1,
      withdrawableStakeLamports: 1_000_000_000n,
    })
  })

  it('applies the current dust threshold to priced tokens', () => {
    const tokens = [
      tok('A', 'dust', { usdPrice: 0.9, usdValue: 0.9 }),
      tok('A', 'valuable', { usdPrice: 3, usdValue: 3 }),
      tok('A', 'valuable', { usdPrice: 20, usdValue: 20 }),
    ]
    const classified = new Map([['A', tokens]])
    const scans = new Map([['A', scan('A', { tokens })]])

    const raised = computeSummary(classified, scans, { ...DEFAULT_SETTINGS, dustUsd: 5 })
    expect(raised.dustCount).toBe(2)
    expect(raised.dustUsd).toBeCloseTo(3.9)

    const lowered = computeSummary(classified, scans, { ...DEFAULT_SETTINGS, dustUsd: 0.5 })
    expect(lowered).toMatchObject({ dustCount: 0, dustUsd: 0 })
  })
})
