import { Keypair, PACKET_DATA_SIZE, SYSVAR_INSTRUCTIONS_PUBKEY } from '@solana/web3.js'
import { findMasterEditionPda, findMetadataPda, findTokenRecordPda } from '@metaplex-foundation/mpl-token-metadata'
import { createUmi } from '@metaplex-foundation/umi-bundle-defaults'
import { publicKey } from '@metaplex-foundation/umi'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { burnNftAction } from '@/solana/ops/nft'
import { compileTx, packActions } from '@/solana/tx/pack'
import type { NftRow } from '@/solana/scan/types'

const k = () => Keypair.generate().publicKey.toBase58()
const owner = k()

function nftRow(over: Partial<NftRow> = {}): NftRow {
  return {
    id: k(),
    owner,
    name: 'Spam NFT',
    image: null,
    standard: 'nft',
    collection: null,
    collectionVerified: null,
    tokenAccount: k(),
    burnable: true,
    reclaimEstLamports: 10_000_000n,
    ...over,
  }
}

function metadataPda(mint: string): string {
  return String(findMetadataPda(createUmi('https://api.mainnet-beta.solana.com'), { mint: publicKey(mint) })[0])
}

const umiForPda = () => createUmi('https://api.mainnet-beta.solana.com')
const editionPda = (mint: string) => String(findMasterEditionPda(umiForPda(), { mint: publicKey(mint) })[0])
const tokenRecordPda = (mint: string, token: string) =>
  String(findTokenRecordPda(umiForPda(), { mint: publicKey(mint), token: publicKey(token) })[0])

beforeEach(() => {
  vi.stubGlobal('fetch', () => {
    throw new Error('network call attempted')
  })
})
afterEach(() => vi.unstubAllGlobals())

describe('burnNftAction', () => {
  it('builds a pNFT burn with verified collection metadata', () => {
    const collection = k()
    const row = nftRow({ standard: 'pnft', collection, collectionVerified: true })
    const a = burnNftAction(row)
    expect(a.instructions[0].programId.toBase58()).toBe('metaqbxxUerdq28cj1RbAWkYQm3ybzjb6a8bt518x1s')
    const keys = a.instructions[0].keys.map((x) => x.pubkey.toBase58())
    expect(keys).toContain(metadataPda(collection))
    expect(keys).toContain(row.tokenAccount)
    expect(keys).toContain(tokenRecordPda(row.id, row.tokenAccount!))
    expect(keys).toContain(editionPda(row.id))
    expect(keys).toContain(SYSVAR_INSTRUCTIONS_PUBKEY.toBase58())
    expect(a.instructions[0].keys.find((x) => x.pubkey.toBase58() === owner)?.isSigner).toBe(true)
    expect(a.kind).toBe('burn-nft')
    expect(a.id).toBe(`burn-nft:${owner}:${row.id}`)
    expect(a.target).toBe(row.id)
    expect(a.label).toBe('Spam NFT')
    expect(a.reclaimLamports).toBe(10_000_000n)
    expect(a.reclaimIsEstimate).toBe(true)
    expect(a.burn).toEqual({ mint: row.id, uiAmount: '1', usdValue: null, requiresTypedConfirm: true })
  })

  it('plain nft burn has master edition but no token record', () => {
    const row = nftRow({ standard: 'nft' })
    const keys = burnNftAction(row).instructions[0].keys.map((x) => x.pubkey.toBase58())
    expect(keys).toContain(editionPda(row.id))
    expect(keys).not.toContain(tokenRecordPda(row.id, row.tokenAccount!))
  })

  it('omits collection metadata when verification is not true', () => {
    const collection = k()
    const a = burnNftAction(nftRow({ collection, collectionVerified: false }))
    const keys = a.instructions[0].keys.map((x) => x.pubkey.toBase58())
    expect(keys).not.toContain(metadataPda(collection))
    expect(a.burn!.requiresTypedConfirm).toBe(false)
  })

  it('throws no_token_account for nft/pnft without a token account', () => {
    expect(() => burnNftAction(nftRow({ tokenAccount: null }))).toThrow('no_token_account')
    expect(() => burnNftAction(nftRow({ standard: 'pnft', tokenAccount: null }))).toThrow('no_token_account')
  })

  it('builds a Core burn', () => {
    const c = burnNftAction(nftRow({ standard: 'core', collection: null, collectionVerified: null, tokenAccount: null }))
    expect(c.instructions[0].programId.toBase58()).toBe('CoREENxT6tW1HoK8ypY1SxRMZTcVPm7R94rH4PZNhX7d')
    expect(c.burn!.requiresTypedConfirm).toBe(false)
    const col = k()
    const d = burnNftAction(nftRow({ standard: 'core', collection: col, collectionVerified: true, tokenAccount: null }))
    expect(d.instructions[0].keys.map((x) => x.pubkey.toBase58())).toContain(col)
  })

  it('falls back to a short address when the name is empty', () => {
    const row = nftRow({ name: '' })
    expect(burnNftAction(row).label).toContain('…')
  })

  it('throws not_burnable for cnft and edition', () => {
    expect(() => burnNftAction(nftRow({ standard: 'cnft' }))).toThrow('not_burnable')
    expect(() => burnNftAction(nftRow({ standard: 'edition' }))).toThrow('not_burnable')
  })

  it('packs 5 pNFT burns into transactions within 1232 bytes', () => {
    const payer = Keypair.generate().publicKey
    const actions = Array.from({ length: 5 }, () => burnNftAction(nftRow({ standard: 'pnft', owner: payer.toBase58() })))
    const groups = packActions(actions, payer)
    expect(groups.flat()).toHaveLength(5)
    for (const g of groups) {
      const size = compileTx(payer, '11111111111111111111111111111111', g.flatMap((a) => a.instructions), 1_400_000, 1).serialize().length
      expect(size).toBeLessThanOrEqual(PACKET_DATA_SIZE)
    }
  })
})
