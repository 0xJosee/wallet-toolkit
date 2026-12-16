import type { TokenMeta } from '@/solana/jupiter'

export interface TokenAccountRow {
  address: string
  owner: string
  mint: string
  program: 'spl' | 'token2022'
  rawAmount: bigint
  decimals: number
  uiAmount: string
  state: 'initialized' | 'frozen'
  delegate: string | null
  withheldAmount: bigint
  rentLamports: bigint
  isNative: boolean
}

export interface NftRow {
  id: string
  owner: string
  name: string
  image: string | null
  standard: 'nft' | 'pnft' | 'edition' | 'core' | 'cnft'
  collection: string | null
  collectionVerified: boolean | null
  tokenAccount: string | null
  burnable: boolean
  reclaimEstLamports: bigint
}

export interface StakeRow {
  address: string
  lamports: bigint
  status: 'active' | 'activating' | 'deactivating' | 'inactive'
  staker: string
  withdrawer: string
  locked: boolean
  canWithdraw: boolean
  canDeactivate: boolean
}

export interface WalletScan {
  owner: string
  solLamports: bigint
  tokens: TokenAccountRow[]
  nfts: NftRow[]
  stakes: StakeRow[]
  dasAvailable: boolean
  scannedAt: number
}

export type TokenCategory = 'wsol' | 'nft' | 'frozen' | 'empty' | 'sus' | 'unpriced' | 'dust' | 'valuable'

export interface ClassifiedToken extends TokenAccountRow {
  category: TokenCategory
  usdPrice: number | null
  usdValue: number | null
  meta: TokenMeta | null
}
