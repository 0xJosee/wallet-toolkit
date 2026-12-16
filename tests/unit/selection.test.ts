import { getAssociatedTokenAddressSync, TOKEN_2022_PROGRAM_ID, TOKEN_PROGRAM_ID } from '@solana/spl-token'
import { Keypair, PublicKey } from '@solana/web3.js'
import { describe, expect, it } from 'vitest'
import { defaultSelection } from '@/components/tools/cleanup-tool'
import { defaultSellSelection } from '@/components/tools/sell-tool'
import type { ClassifiedToken, TokenCategory } from '@/solana/scan/types'

const tok = (category: TokenCategory, o: Partial<ClassifiedToken> = {}): ClassifiedToken => ({
  address: category,
  owner: 'O',
  mint: 'M',
  program: 'spl',
  rawAmount: category === 'empty' ? 0n : 1_000_000n,
  decimals: 6,
  uiAmount: '1',
  state: category === 'frozen' ? 'frozen' : 'initialized',
  delegate: null,
  withheldAmount: 0n,
  rentLamports: 2_039_280n,
  isNative: category === 'wsol',
  category,
  usdPrice: null,
  usdValue: null,
  meta: null,
  ...o,
})

describe('defaultSelection', () => {
  const DUST = 1
  it('preselects close, unwrap and burn by category, never dust or valuable', () => {
    expect(defaultSelection([tok('empty'), tok('wsol'), tok('unpriced'), tok('sus'), tok('dust'), tok('valuable')], DUST))
      .toEqual({ close: ['empty'], unwrap: ['wsol'], burn: ['unpriced', 'sus'], revoke: [] })
  })

  it('preselects a suspicious token for burning only when it is unpriced or below the dust threshold', () => {
    const rows = [
      tok('sus', { address: 'sus-unpriced', usdValue: null }),
      tok('sus', { address: 'sus-dust', usdValue: 0.99 }),
      tok('sus', { address: 'sus-at-threshold', usdValue: 1 }),
      tok('sus', { address: 'sus-valuable', usdValue: 250 }),
    ]
    expect(defaultSelection(rows, DUST).burn).toEqual(['sus-unpriced', 'sus-dust'])
    expect(defaultSelection(rows, 500).burn).toEqual(['sus-unpriced', 'sus-dust', 'sus-at-threshold', 'sus-valuable'])
  })

  it('revokes every delegation except on frozen and NFT accounts', () => {
    const rows = (['empty', 'wsol', 'unpriced', 'sus', 'dust', 'valuable', 'frozen', 'nft'] as const).map((c) =>
      tok(c, { address: `${c}-delegated`, delegate: 'D' }),
    )
    expect(defaultSelection(rows, DUST).revoke).toEqual([
      'empty-delegated',
      'wsol-delegated',
      'unpriced-delegated',
      'sus-delegated',
      'dust-delegated',
      'valuable-delegated',
    ])
  })

  it('never preselects frozen or NFT accounts for anything', () => {
    const sel = defaultSelection([tok('frozen', { rawAmount: 0n }), tok('nft', { decimals: 0, rawAmount: 1n })], DUST)
    expect(sel).toEqual({ close: [], unwrap: [], burn: [], revoke: [] })
  })
})

describe('defaultSellSelection', () => {
  const owner = Keypair.generate().publicKey
  const mint = Keypair.generate().publicKey
  const ata = (m: PublicKey, program = TOKEN_PROGRAM_ID) =>
    getAssociatedTokenAddressSync(m, owner, false, program).toBase58()
  const sellable = (o: Partial<ClassifiedToken>) =>
    tok('dust', { owner: owner.toBase58(), mint: mint.toBase58(), address: ata(mint), usdPrice: 0.2, usdValue: 0.4, ...o })

  it('selects priced dust held in the owner ATA', () => {
    expect(defaultSellSelection([sellable({})])).toEqual([ata(mint)])
  })

  it('skips dust outside the owner ATA, since Jupiter debits the ATA', () => {
    const other = Keypair.generate().publicKey.toBase58()
    expect(defaultSellSelection([sellable({ address: other })])).toEqual([])
  })

  it('uses the token program of the row to derive the ATA', () => {
    const m22 = Keypair.generate().publicKey
    const rows = [
      sellable({ mint: m22.toBase58(), program: 'token2022', address: ata(m22, TOKEN_2022_PROGRAM_ID) }),
      // Address derived for the wrong program: not this account's ATA.
      sellable({ mint: m22.toBase58(), program: 'token2022', address: ata(m22, TOKEN_PROGRAM_ID) }),
    ]
    expect(defaultSellSelection(rows)).toEqual([ata(m22, TOKEN_2022_PROGRAM_ID)])
  })

  it('needs a positive value and the dust category', () => {
    const rows = [
      sellable({ usdValue: 0 }),
      sellable({ usdValue: null, usdPrice: null }),
      sellable({ category: 'valuable', usdValue: 5 }),
      sellable({ category: 'sus' }),
      sellable({ category: 'unpriced', usdValue: null }),
    ]
    expect(defaultSellSelection(rows)).toEqual([])
  })

  it('never selects wrapped SOL, which is unwrapped instead', () => {
    const wsol = new PublicKey('So11111111111111111111111111111111111111112')
    expect(defaultSellSelection([sellable({ category: 'wsol', isNative: true, mint: wsol.toBase58(), address: ata(wsol) })])).toEqual([])
  })

  it('treats an owner that cannot hold an ATA as not sellable instead of throwing', () => {
    const pda = PublicKey.findProgramAddressSync([Buffer.from('x')], TOKEN_PROGRAM_ID)[0].toBase58()
    expect(defaultSellSelection([sellable({ owner: pda }), sellable({ owner: 'not-a-key' })])).toEqual([])
  })
})
