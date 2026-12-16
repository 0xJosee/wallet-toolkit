import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { Connection } from '@solana/web3.js'
import { TOKEN_2022_PROGRAM_ID, TOKEN_PROGRAM_ID } from '@solana/spl-token'
import spl from '../fixtures/rpc/token-accounts-spl.json'
import t22 from '../fixtures/rpc/token-accounts-2022.json'
import dasMissing from '../fixtures/rpc/das-method-not-found.json'
import dasAssets from '../fixtures/rpc/das-assets.json'
import stakes from '../fixtures/rpc/stake-accounts.json'
import { rpcCall } from '@/solana/connection'
import { scanWallet } from '@/solana/scan/fetch'
import { enrichScans } from '@/solana/scan/enrich'
import type { WalletScan } from '@/solana/scan/types'
import type { JupiterClient, TokenMeta } from '@/solana/jupiter'

vi.mock('@/solana/connection', () => ({ rpcCall: vi.fn() }))
const rpc = vi.mocked(rpcCall)

const OWNER = '11111111111111111111111111111112'
const pk = (s: string) => ({ toBase58: () => s })
const fakeConn = () =>
  ({
    getBalance: vi.fn().mockResolvedValue(7_000_000_000),
    getParsedTokenAccountsByOwner: vi.fn(async (_o: unknown, f: { programId: { toBase58(): string } }) => {
      const src = f.programId.toBase58() === TOKEN_PROGRAM_ID.toBase58() ? spl : t22
      return { context: src.context, value: src.value.map((v) => ({ ...v, pubkey: pk(v.pubkey) })) }
    }),
    getParsedProgramAccounts: vi.fn(async () => stakes.map((v) => ({ ...v, pubkey: pk(v.pubkey) }))),
    getEpochInfo: vi.fn().mockResolvedValue({ epoch: 600 }),
  }) as unknown as Connection

beforeEach(() => rpc.mockReset())

describe('scanWallet', () => {
  it('parses token accounts of both programs, DAS NFTs and stakes', async () => {
    rpc.mockResolvedValueOnce(dasAssets)
    const conn = fakeConn()
    const s = await scanWallet(conn, OWNER)
    expect(TOKEN_2022_PROGRAM_ID.toBase58()).toBeTruthy()
    expect(s.solLamports).toBe(7_000_000_000n)
    expect(s.dasAvailable).toBe(true)
    const fee = s.tokens.find((t) => t.address === 'TokAcct2022')!
    expect(fee).toMatchObject({ program: 'token2022', withheldAmount: 5n, rentLamports: 2157600n, rawAmount: 42n, decimals: 9, mint: 'MintFee' })
    const usdc = s.tokens.find((t) => t.address === 'TokAcctSpl1')!
    expect(usdc).toMatchObject({ program: 'spl', withheldAmount: 0n, rentLamports: 2039280n, uiAmount: '1.5', delegate: null })
    expect(s.tokens.find((t) => t.address === 'TokAcctSplFrozen')).toMatchObject({ state: 'frozen', delegate: 'DelegateX' })
    expect(s.nfts).toHaveLength(2)
    expect(s.nfts[0]).toMatchObject({ id: 'NftMint1', standard: 'nft', collection: 'CollA', collectionVerified: true, tokenAccount: null, image: 'https://img/1.png', reclaimEstLamports: 10_000_000n })
    expect(s.nfts[1]).toMatchObject({ standard: 'pnft', collection: null, collectionVerified: null, tokenAccount: 'TokAcctSplFrozen', image: 'https://img/2.png' })
    expect(s.stakes).toHaveLength(2)
    expect(s.stakes.find((x) => x.address === 'StakeA')).toMatchObject({ status: 'active', lamports: 3_000_000_000n, canDeactivate: true })
    expect(s.stakes.find((x) => x.address === 'StakeB')).toMatchObject({ status: 'inactive', canWithdraw: true })
  })

  it('degrades gracefully when DAS is unavailable', async () => {
    rpc.mockRejectedValueOnce(Object.assign(new Error(dasMissing.error.message), { code: dasMissing.error.code }))
    const s = await scanWallet(fakeConn(), OWNER)
    expect(s.dasAvailable).toBe(false)
    expect(s.nfts).toEqual([])
    expect(s.tokens).toHaveLength(3)
  })

  it('points an NFT at the owner account that holds it, not an empty one of the same mint', async () => {
    const acct = (pubkey: string, amount: string) => ({
      pubkey: pk(pubkey),
      account: {
        lamports: 2_039_280,
        owner: TOKEN_PROGRAM_ID.toBase58(),
        executable: false,
        data: {
          program: 'spl-token',
          space: 165,
          parsed: { type: 'account', info: { isNative: false, mint: 'NftMintX', owner: OWNER, state: 'initialized', tokenAmount: { amount, decimals: 0, uiAmountString: amount } } },
        },
      },
    })
    const conn = fakeConn()
    vi.mocked(conn.getParsedTokenAccountsByOwner).mockImplementation(async (_o, f) => ({
      context: { slot: 1 },
      value: 'programId' in f && f.programId.equals(TOKEN_PROGRAM_ID) ? [acct('EmptyFirst', '0'), acct('Holder', '1')] : [],
    }) as never)
    rpc.mockResolvedValueOnce({ items: [{ id: 'NftMintX', interface: 'V1_NFT', content: { metadata: { name: 'x' } }, grouping: [], compression: { compressed: false } }] })
    const s = await scanWallet(conn, OWNER)
    expect(s.nfts[0]).toMatchObject({ id: 'NftMintX', tokenAccount: 'Holder' })
  })

  it('pages DAS 500 assets at a time until a short page', async () => {
    const mk = (i: number) => ({ id: `n${i}`, interface: 'V1_NFT', content: { metadata: { name: 'x' } }, grouping: [], compression: { compressed: true } })
    rpc.mockResolvedValueOnce({ items: Array.from({ length: 500 }, (_, i) => mk(i)) })
    rpc.mockResolvedValueOnce({ items: [mk(500)] })
    const s = await scanWallet(fakeConn(), OWNER)
    expect(rpc).toHaveBeenCalledTimes(2)
    expect(rpc.mock.calls[0][2]).toMatchObject({ page: 1, limit: 500 })
    expect(rpc.mock.calls[1][2]).toMatchObject({ page: 2, limit: 500 })
    expect(s.nfts).toHaveLength(501)
    expect(s.nfts[0]).toMatchObject({ standard: 'cnft', burnable: false, tokenAccount: null, reclaimEstLamports: 0n })
  })
})

const row = (o: Partial<WalletScan['tokens'][number]>): WalletScan['tokens'][number] => ({
  address: 'a', owner: 'O', mint: 'M', program: 'spl', rawAmount: 1n, decimals: 0, uiAmount: '1',
  state: 'initialized', delegate: null, withheldAmount: 0n, rentLamports: 1n, isNative: false, ...o,
})
const scan = (owner: string, tokens: WalletScan['tokens'], dasAvailable: boolean, nfts: WalletScan['nfts'] = []): WalletScan =>
  ({ owner, solLamports: 0n, tokens, nfts, stakes: [], dasAvailable, scannedAt: 0 })
const mkMeta = (mint: string): TokenMeta => ({ mint, symbol: mint, name: mint, icon: null, isSus: false, isVerified: true })
const fakeJup = () => {
  const getPrices = vi.fn(async (m: string[]) => new Map(m.map((x) => [x, 2] as [string, number])))
  const getTokenMeta = vi.fn(async (m: string[]) => new Map(m.map((x) => [x, mkMeta(x)] as [string, TokenMeta])))
  return { jup: { getPrices, getTokenMeta } as unknown as JupiterClient, getPrices, getTokenMeta }
}

describe('enrichScans', () => {
  it('requests each mint once across wallets and computes usdValue', async () => {
    const { jup, getPrices, getTokenMeta } = fakeJup()
    const a = scan('A', [row({ mint: 'X', decimals: 6, rawAmount: 1_500_000n }), row({ mint: 'E', decimals: 6, rawAmount: 0n, address: 'e' })], true)
    const b = scan('B', [row({ mint: 'X', decimals: 6, rawAmount: 3_000_000n }), row({ mint: 'W', isNative: true, address: 'w' })], true)
    const out = await enrichScans([a, b], jup, 1)
    expect(getPrices).toHaveBeenCalledTimes(1)
    expect(getPrices.mock.calls[0][0].sort()).toEqual(['X'])
    expect(getTokenMeta.mock.calls[0][0].sort()).toEqual(['E', 'X'])
    expect(out.get('A')![0]).toMatchObject({ category: 'valuable', usdPrice: 2, usdValue: 3 })
    expect(out.get('A')![1]).toMatchObject({ category: 'empty', usdValue: null, meta: { mint: 'E' } })
    expect(out.get('B')![1].category).toBe('wsol')
  })

  it('treats 0-decimal single-unit accounts as NFTs when DAS is unavailable', async () => {
    const { jup, getPrices } = fakeJup()
    const s = scan('A', [row({ mint: 'Maybe', decimals: 0, rawAmount: 1n })], false)
    const out = await enrichScans([s], jup, 1000)
    expect(out.get('A')![0].category).toBe('nft')
    expect(getPrices).not.toHaveBeenCalled()
  })

  it('uses DAS nft/pnft/edition mints when DAS is available', async () => {
    const { jup } = fakeJup()
    const nftRow = { id: 'MintN', owner: 'A', name: 'n', image: null, standard: 'pnft' as const, collection: null, collectionVerified: null, tokenAccount: 'a', burnable: true, reclaimEstLamports: 0n }
    const s = scan('A', [row({ mint: 'MintN', state: 'frozen' }), row({ mint: 'Fung', decimals: 0, rawAmount: 1n, address: 'f' })], true, [nftRow])
    const out = await enrichScans([s], jup, 1)
    expect(out.get('A')![0].category).toBe('nft')
    expect(out.get('A')![1].category).toBe('nft')
  })

  it('treats 0-decimal single-unit accounts as NFTs even when DAS answered without them', async () => {
    const { jup, getPrices } = fakeJup()
    const s = scan('A', [
      row({ mint: 'Fresh', address: 'f1' }),
      row({ mint: 'FreshFrozen', address: 'f2', state: 'frozen' }),
    ], true, [])
    const out = await enrichScans([s], jup, 1)
    expect(out.get('A')!.map((t) => t.category)).toEqual(['nft', 'nft'])
    expect(getPrices).not.toHaveBeenCalled()
  })
})
