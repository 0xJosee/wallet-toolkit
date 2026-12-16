import type { Connection, VersionedTransaction } from '@solana/web3.js'
import type { Settings } from '@/lib/settings'
import { rpcCall } from '@/solana/connection'

const FALLBACK_MICRO_LAMPORTS = 10_000

function toBase64(bytes: Uint8Array): string {
  let s = ''
  for (const b of bytes) s += String.fromCharCode(b)
  return btoa(s)
}

/**
 * CU price in micro-lamports from Helius `getPriorityFeeEstimate` for this transaction's accounts.
 * Any failure or malformed answer falls back to 10 000. Rounded up, never above the user's cap.
 */
export async function getPriorityMicroLamports(
  conn: Connection,
  tx: VersionedTransaction,
  s: Settings,
): Promise<number> {
  let estimate = FALLBACK_MICRO_LAMPORTS
  try {
    const r = await rpcCall<{ priorityFeeEstimate?: unknown } | null>(conn, 'getPriorityFeeEstimate', [
      {
        transaction: toBase64(tx.serialize()),
        options: { priorityLevel: s.priorityLevel, transactionEncoding: 'base64' },
      },
    ])
    const v = r?.priorityFeeEstimate
    if (typeof v === 'number' && Number.isFinite(v) && v >= 0) estimate = v
  } catch {
    // network / RPC error: keep the fallback
  }
  const max = s.maxPriorityMicroLamports
  const cap = Number.isFinite(max) && max > 0 ? Math.floor(max) : 0
  return Math.min(Math.ceil(estimate), cap)
}
