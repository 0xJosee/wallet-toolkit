import type { TransactionInstruction, VersionedTransaction } from '@solana/web3.js'

export type ActionKind =
  | 'close-empty'
  | 'burn-close'
  | 'unwrap-wsol'
  | 'revoke-delegate'
  | 'burn-nft'
  | 'stake-withdraw'
  | 'stake-deactivate'
  | 'sell'

export interface Action {
  /** `${kind}:${owner}:${target}` */
  id: string
  kind: ActionKind
  owner: string
  /** Token account / mint / stake account. */
  target: string
  label: string
  /** Empty for 'sell' (the transaction comes from Jupiter). */
  instructions: TransactionInstruction[]
  reclaimLamports: bigint
  reclaimIsEstimate: boolean
  burn?: { mint: string; uiAmount: string; usdValue: number | null; requiresTypedConfirm: boolean }
}

export type SimResult = { ok: true; unitsConsumed: number } | { ok: false; error: string; logs: string[] }

export interface PlannedTx {
  id: string
  owner: string
  feePayer: string
  actions: Action[]
  tx: VersionedTransaction
  lastValidBlockHeight: number
  via: 'rpc' | 'jupiter'
  jupiterRequestId?: string
  orderFetchedAt?: number
  simulation: SimResult
  estFeeLamports: bigint
  /** Original sell request and Jupiter's quote; set on `via: 'jupiter'` plans. */
  sell?: {
    mint: string
    tokenAccount: string
    rawAmount: bigint
    outputMint: string
    slippageBps: number | null
    inAmount: string
    outAmount: string
    priceImpactPct: number | null
    gasless: boolean
  }
}

export type TxStatus = 'pending' | 'signing' | 'sent' | 'confirmed' | 'failed'

export interface TxResult {
  planId: string
  status: TxStatus
  signature?: string
  error?: string
}
