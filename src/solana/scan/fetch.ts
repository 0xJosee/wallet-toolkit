import { PublicKey, type Connection } from '@solana/web3.js'
import { TOKEN_2022_PROGRAM_ID, TOKEN_PROGRAM_ID } from '@solana/spl-token'
import { rpcCall } from '@/solana/connection'
import { CORE_RECLAIM_EST_LAMPORTS, NFT_RECLAIM_EST_LAMPORTS, STAKE_PROGRAM_ID } from '@/config/constants'
import { isNftBurnable, nftStandard, stakeStatus, type DasAssetLike, type ParsedStake } from './classify'
import type { NftRow, StakeRow, TokenAccountRow, WalletScan } from './types'

/**
 * DAS page size. One Helius asset is a few KB of JSON (content, metadata attributes, files,
 * compression, royalty, creators...), so a 1000-asset page can pass 4 MB, near the serverless
 * response limit the RPC proxy runs under. 500 keeps a page around 1-2.5 MB.
 */
const DAS_PAGE = 500

interface ParsedTokenInfo {
  mint: string
  state: string
  tokenAmount: { amount: string; decimals: number; uiAmountString?: string }
  delegate?: string
  isNative?: boolean
  extensions?: { extension: string; state?: { withheldAmount?: number | string } }[]
}

interface DasAsset extends DasAssetLike {
  id: string
  content?: { metadata?: { name?: string }; links?: { image?: string }; files?: { uri?: string }[] }
  grouping?: { group_key: string; group_value: string; verified?: boolean }[]
}

async function fetchTokenAccounts(conn: Connection, owner: string): Promise<TokenAccountRow[]> {
  const ownerKey = new PublicKey(owner)
  const rows: TokenAccountRow[] = []
  for (const [programId, program] of [
    [TOKEN_PROGRAM_ID, 'spl'],
    [TOKEN_2022_PROGRAM_ID, 'token2022'],
  ] as const) {
    const res = await conn.getParsedTokenAccountsByOwner(ownerKey, { programId })
    for (const { pubkey, account } of res.value) {
      const data = account.data as { parsed?: { info?: ParsedTokenInfo } }
      const info = data.parsed?.info
      if (!info) continue
      const withheld = info.extensions?.find((e) => e.extension === 'transferFeeAmount')?.state?.withheldAmount
      rows.push({
        address: pubkey.toBase58(),
        owner,
        mint: info.mint,
        program,
        rawAmount: BigInt(info.tokenAmount.amount),
        decimals: info.tokenAmount.decimals,
        uiAmount: info.tokenAmount.uiAmountString ?? info.tokenAmount.amount,
        state: info.state === 'frozen' ? 'frozen' : 'initialized',
        delegate: info.delegate ?? null,
        withheldAmount: withheld !== undefined ? BigInt(withheld) : 0n,
        rentLamports: BigInt(account.lamports),
        isNative: info.isNative === true,
      })
    }
  }
  return rows
}

async function fetchAssets(conn: Connection, owner: string): Promise<DasAsset[]> {
  const all: DasAsset[] = []
  for (let page = 1; ; page++) {
    const res = await rpcCall<{ items?: DasAsset[] }>(conn, 'getAssetsByOwner', {
      ownerAddress: owner,
      page,
      limit: DAS_PAGE,
    })
    const items = res?.items ?? []
    all.push(...items)
    if (items.length < DAS_PAGE) return all
  }
}

/** The owner's account holding the NFT (amount 1), else the first one of that mint. */
function nftTokenAccount(mint: string, tokens: TokenAccountRow[]): string | null {
  const ofMint = tokens.filter((t) => t.mint === mint)
  return (ofMint.find((t) => t.rawAmount === 1n) ?? ofMint[0])?.address ?? null
}

function toNftRow(a: DasAsset, owner: string, tokens: TokenAccountRow[]): NftRow {
  const standard = nftStandard(a)
  const group = a.grouping?.find((g) => g.group_key === 'collection')
  const hasTokenAccount = standard === 'nft' || standard === 'pnft' || standard === 'edition'
  return {
    id: a.id,
    owner,
    name: a.content?.metadata?.name ?? '',
    image: a.content?.links?.image ?? a.content?.files?.[0]?.uri ?? null,
    standard,
    collection: group?.group_value ?? null,
    collectionVerified: group && typeof group.verified === 'boolean' ? group.verified : null,
    tokenAccount: hasTokenAccount ? nftTokenAccount(a.id, tokens) : null,
    burnable: isNftBurnable(standard),
    reclaimEstLamports:
      standard === 'nft' || standard === 'pnft'
        ? NFT_RECLAIM_EST_LAMPORTS
        : standard === 'core'
          ? CORE_RECLAIM_EST_LAMPORTS
          : 0n,
  }
}

async function fetchStakes(conn: Connection, owner: string, nowSec: number): Promise<StakeRow[]> {
  const [accounts, epochInfo] = await Promise.all([
    conn.getParsedProgramAccounts(new PublicKey(STAKE_PROGRAM_ID), {
      filters: [{ memcmp: { offset: 44, bytes: owner } }],
    }),
    conn.getEpochInfo(),
  ])
  const rows: StakeRow[] = []
  for (const { pubkey, account } of accounts) {
    const parsed = (account.data as { parsed?: ParsedStake }).parsed
    if (!parsed || (parsed.type !== 'initialized' && parsed.type !== 'delegated')) continue
    rows.push({
      address: pubkey.toBase58(),
      lamports: BigInt(account.lamports),
      staker: parsed.info.meta.authorized.staker,
      withdrawer: parsed.info.meta.authorized.withdrawer,
      ...stakeStatus(parsed, epochInfo.epoch, nowSec, owner),
    })
  }
  return rows
}

export async function scanWallet(conn: Connection, owner: string): Promise<WalletScan> {
  const now = Date.now()
  const [solLamports, tokens, stakes] = await Promise.all([
    conn.getBalance(new PublicKey(owner)),
    fetchTokenAccounts(conn, owner),
    fetchStakes(conn, owner, Math.floor(now / 1000)),
  ])
  let nfts: NftRow[] = []
  let dasAvailable = true
  try {
    nfts = (await fetchAssets(conn, owner)).map((a) => toNftRow(a, owner, tokens))
  } catch {
    nfts = []
    dasAvailable = false
  }
  return { owner, solLamports: BigInt(solLamports), tokens, nfts, stakes, dasAvailable, scannedAt: now }
}
