export const CUSTOM_RPC_HOSTS: readonly string[] = [
  '*.helius-rpc.com',
  '*.quiknode.pro',
  '*.rpcpool.com',
  'api.mainnet-beta.solana.com',
  '*.g.alchemy.com',
  'rpc.ankr.com',
]

export const MAX_SHARED_WALLETS = 20
export const BATCH_CONCURRENCY = 4
export const DEFAULT_DUST_USD = 1
export const ORDER_MAX_AGE_MS = 30_000
export const SELL_CHUNK = 5
export const NFT_RECLAIM_EST_LAMPORTS = 10_000_000n
export const CORE_RECLAIM_EST_LAMPORTS = 3_000_000n

export const WSOL_MINT = 'So11111111111111111111111111111111111111112'
export const USDC_MINT = 'EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v'
export const STAKE_PROGRAM_ID = 'Stake11111111111111111111111111111111111111'

export const PORTFOLIO_URL = 'https://0xjosee.dev'

/**
 * The public source repository: NEXT_PUBLIC_REPO_URL (inlined at build time) when it is an
 * https://github.com/ URL with a path, else null. Every source link reads it through here and is
 * hidden when it is null, so the key-import page never links to an unchecked address.
 */
export function repoUrl(raw: string | undefined = process.env.NEXT_PUBLIC_REPO_URL): string | null {
  const value = raw?.trim()
  if (!value?.startsWith('https://github.com/')) return null
  try {
    const u = new URL(value)
    const plain = u.protocol === 'https:' && u.hostname === 'github.com' && !u.port && !u.username && !u.password
    return plain && u.pathname.length > 1 ? u.href : null
  } catch {
    return null
  }
}
