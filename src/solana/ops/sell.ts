import { ComputeBudgetProgram, VersionedTransaction, type Connection } from '@solana/web3.js'
import { ORDER_MAX_AGE_MS, SELL_CHUNK } from '@/config/constants'
import type { JupiterClient, JupOrder } from '@/solana/jupiter'
import { simulateTx } from '@/solana/tx/build'
import type { Action, PlannedTx } from '@/solana/types'

export interface SellRequest {
  owner: string
  mint: string
  rawAmount: bigint
  label: string
  usdValue: number | null
}

export type SellQuote = PlannedTx | { req: SellRequest; error: string }

const LAMPORTS_PER_SIGNATURE = 5000n
const SET_COMPUTE_UNIT_LIMIT = 2
const SET_COMPUTE_UNIT_PRICE = 3

/** Base signature fees plus the priority fee from the message's ComputeBudget instructions. */
function estimateFee(tx: VersionedTransaction): bigint {
  const msg = tx.message
  const keys = msg.staticAccountKeys
  const budgetProgram = ComputeBudgetProgram.programId.toBase58()
  let limit: bigint | undefined
  let price: bigint | undefined
  for (const ix of msg.compiledInstructions) {
    if (keys[ix.programIdIndex]?.toBase58() !== budgetProgram) continue
    const d = ix.data
    const view = new DataView(d.buffer, d.byteOffset, d.byteLength)
    if (d[0] === SET_COMPUTE_UNIT_LIMIT && d.length >= 5) limit = BigInt(view.getUint32(1, true))
    else if (d[0] === SET_COMPUTE_UNIT_PRICE && d.length >= 9) price = view.getBigUint64(1, true)
  }
  const priority = limit !== undefined && price !== undefined ? (price * limit + 999_999n) / 1_000_000n : 0n
  return LAMPORTS_PER_SIGNATURE * BigInt(msg.header.numRequiredSignatures) + priority
}

/** Jupiter's response is untrusted: the owner must sign it and it must sell exactly what was asked. */
function parseOrder(order: JupOrder, req: SellRequest): VersionedTransaction | null {
  if (order.inAmount !== req.rawAmount.toString()) return null
  try {
    const tx = VersionedTransaction.deserialize(Buffer.from(order.transaction, 'base64'))
    const idx = tx.message.staticAccountKeys.findIndex((k) => k.toBase58() === req.owner)
    if (idx < 0 || idx >= tx.message.header.numRequiredSignatures) return null
    return tx
  } catch {
    return null
  }
}

async function quoteOne(
  jup: JupiterClient,
  conn: Connection,
  req: SellRequest,
  outputMint: string,
  slippageBps: number | null,
  now: () => number,
): Promise<SellQuote> {
  if (req.rawAmount <= 0n || req.mint === outputMint) return { req, error: 'invalid_request' }

  let order: JupOrder
  try {
    order = await jup.getOrder({
      inputMint: req.mint,
      outputMint,
      amount: req.rawAmount,
      taker: req.owner,
      slippageBps,
    })
  } catch (e) {
    return { req, error: (e instanceof Error && e.message) || 'order_failed' }
  }
  if (!order.transaction) return { req, error: 'order_unavailable' }
  const tx = parseOrder(order, req)
  if (!tx) return { req, error: 'order_invalid' }

  const simulation = await simulateTx(conn, tx, { replaceRecentBlockhash: false })
  const action: Action = {
    kind: 'sell',
    id: `sell:${req.owner}:${req.mint}`,
    owner: req.owner,
    target: req.mint,
    label: req.label,
    instructions: [],
    reclaimLamports: 0n,
    reclaimIsEstimate: false,
  }
  return {
    id: crypto.randomUUID(),
    owner: req.owner,
    feePayer: req.owner,
    actions: [action],
    tx,
    lastValidBlockHeight: order.lastValidBlockHeight,
    via: 'jupiter',
    jupiterRequestId: order.requestId,
    orderFetchedAt: now(),
    simulation,
    estFeeLamports: order.gasless ? 0n : estimateFee(tx),
    sell: {
      mint: req.mint,
      rawAmount: req.rawAmount,
      outputMint,
      slippageBps,
      inAmount: order.inAmount,
      outAmount: order.outAmount,
      priceImpactPct: order.priceImpactPct,
      gasless: order.gasless,
    },
  }
}

/** One Jupiter order per token, requested concurrently (the client rate-limits); output order = input order. */
export function quoteSells(
  jup: JupiterClient,
  conn: Connection,
  reqs: SellRequest[],
  outputMint: string,
  slippageBps: number | null,
  now: () => number = Date.now,
): Promise<SellQuote[]> {
  return Promise.all(reqs.map((r) => quoteOne(jup, conn, r, outputMint, slippageBps, now)))
}

/** Re-quotes Jupiter plans older than ORDER_MAX_AGE_MS; a failed re-quote leaves the old plan marked unsendable. */
export function refreshStale(
  jup: JupiterClient,
  conn: Connection,
  plans: PlannedTx[],
  now: number,
): Promise<PlannedTx[]> {
  return Promise.all(
    plans.map(async (plan) => {
      const s = plan.sell
      if (
        plan.via !== 'jupiter' ||
        plan.orderFetchedAt === undefined ||
        !s ||
        now - plan.orderFetchedAt <= ORDER_MAX_AGE_MS
      ) {
        return plan
      }
      const label = plan.actions[0]?.label ?? s.mint
      const req: SellRequest = { owner: plan.owner, mint: s.mint, rawAmount: s.rawAmount, label, usdValue: null }
      const r = await quoteOne(jup, conn, req, s.outputMint, s.slippageBps, () => now)
      if ('error' in r) return { ...plan, simulation: { ok: false as const, error: r.error, logs: [] } }
      return r
    }),
  )
}

export function chunkSells<T>(items: T[]): T[][] {
  const out: T[][] = []
  for (let i = 0; i < items.length; i += SELL_CHUNK) out.push(items.slice(i, i + SELL_CHUNK))
  return out
}
